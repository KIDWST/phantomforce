/** The existing startup/tick may wake this fixed internal runner. It never
 * dispatches scheduler job IDs, provider sends or caller-authored actions. */
import type { HostedIntakeWorkflowService } from "./hosted-intake-workflows-service.js";
export function startHostedIntakeWorkflowRunner(service: HostedIntakeWorkflowService, options: { intervalMs?: number; logger?: { info(message: string): void; warn(message: string): void } } = {}) {
  const interval = options.intervalMs ?? 60_000, logger = options.logger;
  if (!Number.isSafeInteger(interval) || interval < 1000 || interval > 3600_000) throw Error("Invalid internal workflow interval");
  let stopped = false, timer: ReturnType<typeof setTimeout> | undefined;
  const tick = async () => { if (stopped) return;
    try { const result = await service.runDue(); if (result.processed || result.attention) logger?.info(`Internal intake workflow cycle: ${result.processed} task(s) created; ${result.attention} attention outcome(s).`); }
    catch { logger?.warn("Internal intake workflow cycle requires review. Saved sources and work were preserved."); }
    finally { if (!stopped) { timer = setTimeout(() => { void tick(); }, interval); timer.unref(); } }
  };
  void tick(); return () => { stopped = true; if (timer) clearTimeout(timer); };
}
