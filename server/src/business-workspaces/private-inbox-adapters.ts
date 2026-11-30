/** Request-local private sources have independent availability and durable data
 * owners. A failing provider must not remove another brand source's response. */
import type { OperationsInboxEphemeralAdapter, OperationsInboxEphemeralSnapshot, OperationsInboxSource } from "./operations-inbox.js";
export function composePrivateInboxAdapters(inputs: { unavailable: OperationsInboxSource; adapter: OperationsInboxEphemeralAdapter }[]): OperationsInboxEphemeralAdapter {
  if (!inputs.length || inputs.length > 10 || new Set(inputs.map(row => row.unavailable.id)).size !== inputs.length) throw Error("invalid_private_inbox_adapters");
  const sources = inputs.map(row => ({ unavailable: structuredClone(row.unavailable), adapter: row.adapter }));
  async function snapshot(method: "read" | "sync"): Promise<OperationsInboxEphemeralSnapshot> {
    const snapshots = await Promise.all(sources.map(async ({ unavailable, adapter }) => {
      try {
        const value = await adapter[method]();
        if (!Array.isArray(value.sources) || value.sources.length !== 1 || value.sources[0]?.id !== unavailable.id || !Array.isArray(value.items) || value.items.length > 1000 || value.items.some(item => item.source !== unavailable.id)) throw Error("invalid_private_inbox_snapshot");
        return value;
      } catch { return { items: [], sources: [structuredClone(unavailable)] }; }
    }));
    return { items: snapshots.flatMap(row => row.items), sources: snapshots.flatMap(row => row.sources) };
  }
  return { read: () => snapshot("read"), sync: () => snapshot("sync"), async triage(id, input) {
    let failure: unknown;
    for (const { adapter } of sources) {
      try { const item = await adapter.triage(id, input); if (item) return item; }
      catch (error) { failure ??= error; }
    }
    if (failure) throw failure;
    return null;
  } };
}
