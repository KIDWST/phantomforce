/** Request-local private sources have independent availability and durable data
 * owners. A failing provider must not remove another brand source's response. */
import type { OperationsInboxEphemeralAdapter, OperationsInboxEphemeralSnapshot, OperationsInboxSource } from "./operations-inbox.js";
export function composePrivateInboxAdapters(inputs: { unavailable: OperationsInboxSource; adapter: OperationsInboxEphemeralAdapter }[]): OperationsInboxEphemeralAdapter {
  if (!inputs.length || inputs.length > 10 || new Set(inputs.map(row => row.unavailable.id)).size !== inputs.length) throw Error("invalid_private_inbox_adapters");
  const sources = inputs.map(row => ({ unavailable: structuredClone(row.unavailable), adapter: row.adapter }));
  type Part = { unavailable: OperationsInboxSource; adapter: OperationsInboxEphemeralAdapter; value: OperationsInboxEphemeralSnapshot; failed: boolean };
  const owned = new WeakMap<OperationsInboxEphemeralSnapshot, Part[]>();
  const ownedItems = new WeakMap<import("./operations-inbox.js").OperationsInboxItem, OperationsInboxEphemeralAdapter>();
  const unavailable = (source: OperationsInboxSource): OperationsInboxEphemeralSnapshot => ({ items: [], sources: [structuredClone(source)] });
  const update = (target: OperationsInboxEphemeralSnapshot, parts: Part[]) => { target.items = parts.flatMap(row => row.value.items); target.sources = parts.flatMap(row => row.value.sources); };
  async function snapshot(method: "read" | "sync"): Promise<OperationsInboxEphemeralSnapshot> {
    const snapshots = await Promise.all(sources.map(async ({ unavailable: source, adapter }): Promise<Part> => {
      try {
        const value = await adapter[method]();
        if (!Array.isArray(value.sources) || value.sources.length !== 1 || value.sources[0]?.id !== source.id || !Array.isArray(value.items) || value.items.length > (source.id === "hosted-intake" ? 200 : source.id === "native-project-booking" ? 100 : 1000) || value.items.some(item => item.source !== source.id)) throw Error("invalid_private_inbox_snapshot");
        return { value, adapter, unavailable: source, failed: false };
      } catch { return { value: unavailable(source), adapter, unavailable: source, failed: true }; }
    }));
    const result = { items: [], sources: [] } as OperationsInboxEphemeralSnapshot; update(result, snapshots); owned.set(result, snapshots); return result;
  }
  return { read: () => snapshot("read"), sync: () => snapshot("sync"), async prepareView(value) {
    const parts = owned.get(value); if (!parts) throw Error("invalid_private_inbox_view");
    const guards = await Promise.all(parts.map(async part => {
      if (part.failed || !part.adapter.prepareView) return null;
      try { return { part, guard: await part.adapter.prepareView(part.value) }; }
      catch { part.failed = true; part.value = unavailable(part.unavailable); return null; }
    })); update(value, parts);
    return { assertCurrent(access) {
      for (const part of parts) if (!part.failed && part.adapter.requiresManagement && access?.canManage !== true) { part.failed = true; part.value = unavailable(part.unavailable); }
      for (const row of guards) if (row && !row.part.failed) {
        try { const result: unknown = row.guard.assertCurrent(access); if (result !== undefined) { if (result && typeof (result as { catch?: unknown }).catch === "function") void (result as Promise<unknown>).catch(() => undefined); throw Error("invalid_async_private_inbox_assertion"); } }
        catch { row.part.failed = true; row.part.value = unavailable(row.part.unavailable); }
      }
      update(value, parts);
    } };
  }, async prepareItemView(item) {
    const adapter = ownedItems.get(item); if (!adapter) throw Error("invalid_private_inbox_item_view");
    const guard = adapter.prepareItemView ? await adapter.prepareItemView(item) : { assertCurrent() {} };
    return { assertCurrent(access) { if (adapter.requiresManagement && access?.canManage !== true) throw Error("private_inbox_manager_required"); return guard.assertCurrent(access); } };
  }, async triage(id, input) {
    let failure: unknown;
    for (const { adapter } of sources) {
      try { const item = await adapter.triage(id, input); if (item) { ownedItems.set(item, adapter); return item; } }
      catch (error) { failure ??= error; }
    }
    if (failure) throw failure;
    return null;
  } };
}
