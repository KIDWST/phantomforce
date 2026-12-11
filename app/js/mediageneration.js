import { ctx, currentTenantId, session } from "./store.js?v=phantom-live-20261211-296";

function headers() {
  const token = session.token();
  const nativeSession = session.get?.()?.sessionId || ctx.session?.sessionId;
  return {
    "Content-Type": "application/json",
    "x-phantomforce-business": currentTenantId(),
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...(nativeSession ? { "x-phantomforce-session": nativeSession } : {}),
  };
}

async function request(path, options = {}) {
  const tenant = currentTenantId(), native = ctx.session, token = session.token();
  const response = await fetch(path, {
    credentials: "same-origin", cache: "no-store", redirect: "error", signal: AbortSignal.timeout(15000),
    ...options, headers: { ...headers(), ...(options.headers || {}) },
  });
  const payload = await response.json().catch(() => null);
  if (tenant !== currentTenantId() || native !== ctx.session || token !== session.token() || payload?.tenant_id && payload.tenant_id !== tenant) {
    throw new DOMException("The workspace or sign-in changed. Reopen Media Lab.", "AbortError");
  }
  if (!response.ok || !payload?.ok) {
    const message = response.status === 401 ? "Sign in again to create or check render jobs."
      : payload?.error === "media_lab_access_required" ? "This workspace does not have permission to run renders."
      : response.status === 403 ? "Render jobs are blocked for this workspace. Check your workspace access."
      : "Render jobs are temporarily unavailable. Try again.";
    throw Object.assign(new Error(message), { status: response.status });
  }
  return payload;
}

export async function listMediaJobs({ activeOnly = false } = {}) {
  const query = new URLSearchParams({ tenant_id: currentTenantId(), active: activeOnly ? "true" : "false" });
  const payload = await request(`/api/media-generation/jobs?${query}`);
  return Array.isArray(payload.jobs) ? payload.jobs : [];
}

export function listActiveMediaJobs() {
  return listMediaJobs({ activeOnly: true });
}

export async function createMediaJob(input) {
  const payload = await request("/api/media-generation/jobs", {
    method: "POST",
    body: JSON.stringify({
      tenant_id: currentTenantId(),
      idempotency_key: input.idempotencyKey,
      modality: input.modality,
      prompt: input.prompt,
      provider: input.provider,
      model: input.model,
      parameters: input.parameters || {},
      reference_asset_ids: input.referenceAssetIds || [],
    }),
  });
  return payload.job;
}

export async function transitionMediaJob(jobId, status, details = {}) {
  const payload = await request(`/api/media-generation/jobs/${encodeURIComponent(jobId)}`, {
    method: "PATCH",
    body: JSON.stringify({
      tenant_id: currentTenantId(),
      status,
      output_asset_ids: details.outputAssetIds || [],
      error_code: details.errorCode || "",
      error_message: details.errorMessage || "",
    }),
  });
  return payload.job;
}

export async function retryMediaJob(jobId) {
  const payload = await request(`/api/media-generation/jobs/${encodeURIComponent(jobId)}/retry`, {
    method: "POST",
    body: JSON.stringify({
      tenant_id: currentTenantId(),
      idempotency_key: `retry-${jobId}-${Date.now()}-${crypto.randomUUID?.() || Math.random().toString(16).slice(2)}`,
    }),
  });
  return payload.job;
}
