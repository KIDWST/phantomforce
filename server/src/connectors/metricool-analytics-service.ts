import { createMetricoolMcpClient, METRICOOL_MCP_CALLBACK_URI, type MetricoolReadSemantic, type MetricoolMcpSession } from "./metricool-mcp-client.js";
import { MetricoolStoreError, type MetricoolActor, type MetricoolStore } from "./metricool-store.js";
import { boundedMetricoolReport, metricoolArguments, metricoolBrands, metricoolData, metricoolFields, metricoolPeriod, metricoolReport, type MetricoolNetwork } from "./metricool-analytics-data.js";

type Client = ReturnType<typeof createMetricoolMcpClient>;
export function createMetricoolAnalyticsService(options: { store: MetricoolStore; client?: Client; now?: () => number }) {
  const store = options.store, client = options.client || createMetricoolMcpClient(), now = options.now || Date.now;
  async function status(actor: MetricoolActor) {
    const metadata = await store.status(actor), brands = await store.brands(actor), saved = await store.artifacts(actor), artifact = await store.artifact(actor), final = await store.status(actor);
    if (metadata.version !== brands.version || metadata.version !== saved.version || metadata.version !== final.version || saved.artifacts.some(value => value.brandId !== brands.selectedBrand?.id) || artifact && artifact.brandId !== brands.selectedBrand?.id) throw new MetricoolStoreError("METRICOOL_CONFLICT", 409);
    const reports = saved.artifacts.map(boundedMetricoolReport);
    const report = artifact ? reports.find(value => value.network === artifact.network) || null : null;
    const pending = !!metadata.pending && metadata.pending.expiresAt > now();
    const publicBrand = (brand: { id: string; name: string }) => ({ id: brand.id, name: brand.name });
    return { connection: { state: pending ? "authorizing" : !metadata.connected ? "disconnected" : metadata.connection!.tokenExpiresAt <= now() ? "attention" : brands.selectedBrand && report ? "ready" : "authorized",
      version: metadata.version, brands: brands.brands.map(publicBrand), selectedBrand: brands.selectedBrand ? publicBrand(brands.selectedBrand) : null,
      ...(brands.selectedBrand?.networks !== undefined ? { networks: brands.selectedBrand.networks } : {}), lastRefreshedAt: report?.observedAt || null, pending }, report, reports };
  }
  async function start(actor: MetricoolActor, expectedVersion: number) {
    const beforeRequest = async () => { if ((await store.status(actor)).version !== expectedVersion) throw new MetricoolStoreError("METRICOOL_CONFLICT", 409); };
    await beforeRequest();
    const registered = await client.register({ redirectUri: METRICOOL_MCP_CALLBACK_URI, clientName: "PhantomForce private ChicagoShots analytics", beforeRequest });
    const pending = await store.start(actor, { expectedVersion, oauth: { clientId: registered.clientId, redirectUri: METRICOOL_MCP_CALLBACK_URI } });
    const authorization = client.authorization({ clientId: registered.clientId, redirectUri: registered.redirectUri, state: pending.state, codeChallenge: pending.codeChallenge });
    return { authorizationUrl: authorization.authorizationUrl, state: pending.state, attemptId: pending.attemptId };
  }
  async function call(session: MetricoolMcpSession, semantic: MetricoolReadSemantic, fields: Parameters<typeof metricoolArguments>[1]) {
    const tools = (await session.listReadTools()).filter(tool => tool.semantic === semantic);
    if (tools.length !== 1) throw new MetricoolStoreError("METRICOOL_TOOL_UNAVAILABLE");
    return metricoolData(await session.callReadTool({ name: tools[0]!.name, arguments: metricoolArguments(tools[0]!, fields) }));
  }
  async function complete(actor: MetricoolActor, input: { attemptId: string; state: string; code: string }) {
    const attempt = await store.consume(actor, { attemptId: input.attemptId, state: input.state });
    const tokens = await client.exchange({ ...attempt.oauth, code: input.code, codeVerifier: attempt.codeVerifier, beforeRequest: () => store.assertExchange(actor, attempt.lease) });
    const saved = await store.install(actor, attempt.lease, tokens);
    let connection = await store.connection(actor, saved.version);
    const session = await client.connect({ accessToken: connection.tokens.accessToken, beforeRequest: () => store.assertConnection(actor, connection.lease) });
    try { const brands = metricoolBrands(await call(session, "brands", {})); connection = await store.setBrands(actor, connection.lease, brands); }
    finally { session.close(); }
    return status(actor);
  }
  async function select(actor: MetricoolActor, expectedVersion: number, brandId: string) {
    const connection = await store.connection(actor, expectedVersion);
    await store.selectBrand(actor, connection.lease, brandId);
    return status(actor);
  }
  async function credentials(actor: MetricoolActor, expectedVersion: number) {
    let connection = await store.connection(actor, expectedVersion);
    if (connection.tokens.expiresAt <= now() + 60000) {
      if (!connection.tokens.refreshToken) throw new MetricoolStoreError("METRICOOL_AUTH_REQUIRED");
      const tokens = await client.refresh({ clientId: connection.oauth.clientId, refreshToken: connection.tokens.refreshToken, beforeRequest: () => store.assertConnection(actor, connection.lease) });
      connection = await store.refresh(actor, connection.lease, tokens);
    }
    return connection;
  }
  async function accounts(actor: MetricoolActor, expectedVersion: number) {
    let connection = await credentials(actor, expectedVersion);
    const session = await client.connect({ accessToken: connection.tokens.accessToken, beforeRequest: () => store.assertConnection(actor, connection.lease) });
    try { connection = await store.setBrands(actor, connection.lease, metricoolBrands(await call(session, "brands", {}))); }
    finally { session.close(); }
    return status(actor);
  }
  async function refresh(actor: MetricoolActor, expectedVersion: number, network: MetricoolNetwork) {
    let connection = await credentials(actor, expectedVersion);
    if (!connection.selectedBrand) throw new MetricoolStoreError("METRICOOL_INPUT", 400);
    const session = await client.connect({ accessToken: connection.tokens.accessToken, beforeRequest: () => store.assertConnection(actor, connection.lease) });
    try {
      const brands = metricoolBrands(await call(session, "brands", {}));
      connection = await store.setBrands(actor, connection.lease, brands);
      if (!connection.selectedBrand) throw new MetricoolStoreError("METRICOOL_AUTH_REQUIRED");
      if (connection.selectedBrand.networks && !connection.selectedBrand.networks.includes(network)) throw new MetricoolStoreError("METRICOOL_NETWORK_NOT_CONNECTED", 400);
      const available = await call(session, "available_metrics", { network, connector: "evolution" });
      const fields = metricoolFields(available, network), metricIds = fields.map(field => field.id), period = metricoolPeriod(now(), connection.selectedBrand.timezone || "UTC");
      const result = await call(session, "analytics", { brandId: connection.selectedBrand.id, network, metrics: metricIds, ...period });
      const artifact = { brandId: connection.selectedBrand.id, network, from: period.from, to: period.to, metricIds, result: { format: "metricool-bound-report-v1", ...(connection.selectedBrand.timezone ? { timezone: connection.selectedBrand.timezone } : {}), fields, data: result }, observedAt: new Date(now()).toISOString() };
      metricoolReport(artifact); // Unsupported data never replaces a verified report.
      await store.storeArtifact(actor, connection.lease, artifact);
    } finally { session.close(); }
    return status(actor);
  }
  async function disconnect(actor: MetricoolActor, expectedVersion: number) { await store.disconnect(actor, { expectedVersion }); return status(actor); }
  return { status, start, complete, select, refresh, accounts, disconnect };
}
