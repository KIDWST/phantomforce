/* Test-only OAuth and read provider. All tokens, identities and keys below are
 * synthetic. Runtime factories are supplied by the actual phase checkout. */
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
export async function checkpointGoogleProvider({ root, createRuntime, authority, now }) {
  await mkdir(root, { recursive: true });
  const pair = generateKeyPairSync('rsa', { modulusLength: 2048 }), jwk = { ...pair.publicKey.export({ format: 'jwk' }), kid: 'checkpoint-fixture', alg: 'RS256', use: 'sig' };
  const client = { key: 'checkpoint-fixture', projectId: 'checkpoint-fixture-project', clientId: 'checkpoint-fixture.apps.googleusercontent.com', clientSecret: 'fixture-only-client-secret', redirectUri: 'https://app.example.test/app/google-mailbox-callback.html', features: ['gmail-inbox'] };
  const ctx = { tenantId: 'hot-flash-docs', userId: 'fixture-owner', authSessionId: 'fixture-owner-session-123456' }, adminCtx = { ...ctx, userId: 'fixture-admin', authSessionId: 'fixture-admin-session-123456' }, codes = new Map(), calls = [];
  const scope = 'openid email https://www.googleapis.com/auth/gmail.readonly';
  const response = (url, body, status = 200) => { const result = Response.json(body, { status }); Object.defineProperty(result, 'url', { value: url }); return result; };
  const fetcher = async (input, init) => {
    const url = String(input); calls.push({ url, method: init?.method || 'GET' });
    if (url === 'https://www.googleapis.com/oauth2/v3/certs') return response(url, { keys: [jwk] });
    if (url === 'https://oauth2.googleapis.com/token') {
      const body = new URLSearchParams(String(init?.body)), refresh = body.get('grant_type') === 'refresh_token', account = refresh ? [...codes.values()].find(value => 'fixture-refresh-' + value.subject === body.get('refresh_token')) : codes.get(body.get('code'));
      if (!account) throw Error('Unexpected synthetic token operation');
      if (refresh) return response(url, { access_token: account.token, token_type: 'Bearer', expires_in: 3600, scope });
      const head = Buffer.from(JSON.stringify({ alg: 'RS256', kid: jwk.kid })).toString('base64url'), claims = Buffer.from(JSON.stringify({ iss: 'https://accounts.google.com', aud: client.clientId, sub: account.subject, nonce: account.nonce, iat: Math.floor(now() / 1000), exp: Math.floor(now() / 1000) + 3600, email: account.email, email_verified: true })).toString('base64url'), unsigned = head + '.' + claims;
      return response(url, { access_token: account.token, refresh_token: 'fixture-refresh-' + account.subject, token_type: 'Bearer', expires_in: 3600, scope, id_token: unsigned + '.' + sign('RSA-SHA256', Buffer.from(unsigned), pair.privateKey).toString('base64url') });
    }
    const parsed = new URL(url), token = new Headers(init?.headers).get('authorization')?.replace(/^Bearer /u, ''), account = [...codes.values()].find(value => value.token === token);
    if (parsed.origin !== 'https://gmail.googleapis.com' || !account || init?.method && init.method !== 'GET') throw Error('Unexpected synthetic provider operation');
    if (parsed.pathname.endsWith('/profile')) return response(url, { emailAddress: account.email, historyId: '100', messagesTotal: 1, threadsTotal: 1 });
    if (parsed.pathname.endsWith('/messages')) return response(url, { messages: [{ id: 'm_fixture', threadId: 't_fixture' }] });
    if (parsed.pathname.endsWith('/messages/m_fixture')) return response(url, { id: 'm_fixture', threadId: 't_fixture', historyId: '100', internalDate: String(now() - 1000), labelIds: ['INBOX'], snippet: 'Private synthetic preview', payload: { mimeType: 'text/plain', headers: [{ name: 'From', value: 'synthetic@example.test' }, { name: 'To', value: account.email }, { name: 'Subject', value: 'Synthetic private message' }], body: { data: Buffer.from('Synthetic private body').toString('base64url') } } });
    throw Error('Unexpected synthetic read endpoint');
  };
  const session = (userId, id, role) => ({ id: 'db:' + id, authSessionId: id, userId, label: 'Synthetic checkpoint login', role: 'client', businessTenantId: ctx.tenantId, orgId: ctx.tenantId, canManageAccess: false, memberships: [{ orgId: ctx.tenantId, orgName: 'Synthetic workspace', role }] });
  const env = { PHANTOMFORCE_GOOGLE_DATA_DIR: root, PHANTOMFORCE_OAUTH_VAULT_SECRET: 'checkpoint-synthetic-original-master-key-at-least32chars', PHANTOMFORCE_OAUTH_VAULT_KEY_ID: 'checkpoint-original-key', PHANTOMFORCE_GOOGLE_OAUTH_CLIENTS: JSON.stringify([client]), PHANTOMFORCE_NATIVE_GMAIL_ENABLED: 'true', PHANTOMFORCE_GOOGLE_LEGACY_COVERAGE: 'complete-managed' };
  const runtime = createRuntime({ env, now, maintenanceReady: () => true, allowedOrigins: ['https://app.example.test'], transport: { fetcher }, categories: async () => [],
    loadCurrentSession: async id => id === adminCtx.authSessionId ? session(adminCtx.userId, id, 'admin') : id === ctx.authSessionId && !authority.expired ? session(ctx.userId, id, authority.role) : undefined,
    loadCurrentMembershipRole: async (_tenant, userId) => userId === adminCtx.userId ? 'admin' : authority.role });
  const startBody = { clientKey: client.key, intent: 'connect', expectedConnectionVersion: 0, routing: { mode: 'dedicated' }, autoSync: { enabled: false } };
  async function connect(subject) {
    const start = await runtime.start(ctx, { ...startBody, startRequestId: Buffer.from(subject.padEnd(32, 'x')).toString('base64url') });
    const url = new URL(start.authorizationUrl), code = 'fixture-code-' + subject;
    codes.set(code, { subject, email: subject + '@example.test', nonce: url.searchParams.get('nonce'), token: 'fixture-access-' + subject });
    const result = await runtime.complete(ctx, { recordId: start.recordId, attemptId: start.attemptId, attemptVersion: start.attemptVersion, expectedConnectionVersion: start.connectionVersion, code, state: url.searchParams.get('state') });
    if (!result.received) throw Error('Synthetic grant did not install');
    return result;
  }
  return { runtime, env, ctx, adminCtx, connect, calls, startBody };
}
