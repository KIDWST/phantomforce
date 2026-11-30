/* Platform-owner configuration only. Secrets are collected from password inputs
   directly for one authenticated POST, then cleared before awaiting its result. */
const esc = value => String(value ?? "").replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
const features = ["gmail-inbox", "youtube-inbox", "youtube-analytics"];
export function providerConfigurationView(payload) {
  if (!payload || payload.ok !== true || !Number.isSafeInteger(payload.revision) || payload.revision < 0 || !Array.isArray(payload.clients) || payload.clients.length > 20
    || typeof payload.callbackUri !== "string" || !["unknown", "complete-managed"].includes(payload.legacyCoverage)) throw new Error("Google app setup could not be verified. Refresh to try again.");
  return { ok: true, revision: payload.revision, enabled: payload.enabled === true, youtubeEnabled: payload.youtubeEnabled === true, legacyCoverage: payload.legacyCoverage, managedByEnvironment: payload.managedByEnvironment === true,
    encryptionReady: payload.encryptionReady === true, repairRequired: payload.repairRequired === true, canEdit: payload.canEdit === true, callbackUri: payload.callbackUri,
    clients: payload.clients.map(row => ({ key: String(row.key || ""), projectId: String(row.projectId || ""), clientId: String(row.clientId || ""), redirectUri: String(row.redirectUri || payload.callbackUri),
      features: Array.isArray(row.features) ? features.filter(feature => row.features.includes(feature)) : [], secretConfigured: row.secretConfigured === true })) };
}
export function createGmailProviderConfigurationClient({ getTenant = () => "", getToken = () => "", getSessionId = () => "", getIdentity, fetcher = (...args) => fetch(...args), eventTarget = globalThis.window, onInvalidate = () => {} } = {}) {
  const tenant = getTenant(), identity = () => getIdentity ? getIdentity() : `${getToken()}|${getSessionId()}`, captured = identity(), controllers = new Set(); let disposed = false;
  const active = () => !disposed && getTenant() === tenant && identity() === captured;
  const invalidate = () => { if (disposed) return; disposed = true; for (const controller of controllers) controller.abort(); controllers.clear(); onInvalidate(); };
  const storage = () => { if (!active()) invalidate(); };
  for (const event of ["pf:business-switch-start", "pf:session-change", "pagehide"]) eventTarget?.addEventListener(event, invalidate);
  eventTarget?.addEventListener("storage", storage);
  async function request(body) {
    if (!active()) { invalidate(); throw new Error("The workspace or sign-in changed. Reopen platform setup."); }
    const controller = new AbortController(), timeout = setTimeout(() => controller.abort(), 20_000); controllers.add(controller);
    try {
      const token = getToken(), sessionId = getSessionId();
      const response = await fetcher("/api/native-google/configuration", { method: body === undefined ? "GET" : "POST", cache: "no-store", signal: controller.signal,
        headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(sessionId ? { "x-phantomforce-session": sessionId } : {}), ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      const payload = await response.json().catch(() => ({}));
      if (!active()) { invalidate(); throw new Error("The workspace or sign-in changed. Reopen platform setup."); }
      if (!response.ok || payload.ok !== true) throw Object.assign(new Error(payload.code === "GOOGLE_CONFIGURATION_AUTHORITY" ? "Current platform-owner access and verified connection coverage are required. Existing connections may need a managed migration."
        : response.status === 401 || response.status === 403 ? "Current platform-owner access is required."
        : response.status === 409 ? "Google app setup changed. Refresh and review it before saving." : response.status === 400 ? "Check the app fields, client secret and coverage confirmation."
          : "Google app setup could not be verified. Refresh its saved status before trying again."), { status: response.status });
      return providerConfigurationView(payload);
    } finally { clearTimeout(timeout); controllers.delete(controller); }
  }
  return { active, load: () => request(), save: body => request(body), destroy() { invalidate(); for (const event of ["pf:business-switch-start", "pf:session-change", "pagehide"]) eventTarget?.removeEventListener(event, invalidate); eventTarget?.removeEventListener("storage", storage); } };
}
let activeModal = null;
export function openGmailProviderSetup(options = {}) {
  activeModal?.close();
  const document = options.document || globalThis.document, opener = options.trigger || document.activeElement, dialog = document.createElement("dialog");
  dialog.className = "gm-provider-dialog"; dialog.setAttribute("aria-labelledby", "gm-provider-title"); document.body.append(dialog);
  let closed = false, snapshot = null, busy = false;
  const clearSecrets = () => { dialog.querySelectorAll('input[type="password"]').forEach(input => { input.value = ""; input.removeAttribute("value"); }); };
  const controller = { close() { if (closed) return; closed = true; clearSecrets(); client.destroy(); snapshot = null; dialog.close(); dialog.replaceChildren(); dialog.remove(); if (activeModal === controller) activeModal = null; if (opener?.isConnected) opener.focus({ preventScroll: true }); }, refresh };
  const client = createGmailProviderConfigurationClient({ ...options, onInvalidate: controller.close });
  activeModal = controller;
  function rowHtml(row, index) {
    return `<fieldset class="gm-provider-client" data-gp-client data-original="${index}"><legend>Google app ${index + 1}</legend><div class="gm-provider-fields"><label>App key<input name="key" required maxlength="160" pattern="[A-Za-z0-9][A-Za-z0-9._:\\-]{0,159}" value="${esc(row.key)}"></label><label>Google Cloud project ID<input name="projectId" required maxlength="160" pattern="[A-Za-z0-9][A-Za-z0-9._:\\-]{0,159}" value="${esc(row.projectId)}"></label></div><label>OAuth client ID<input name="clientId" required maxlength="300" pattern="[A-Za-z0-9_\\-]+\\.apps\\.googleusercontent\\.com" value="${esc(row.clientId)}" spellcheck="false"></label><label>Authorized redirect URI<input name="redirectUri" readonly value="${esc(row.redirectUri)}" spellcheck="false"></label><div class="gm-provider-features">${features.map(feature => `<label class="gm-check"><input type="checkbox" name="feature" value="${feature}"${row.features.includes(feature) ? " checked" : ""}><span>${feature === "gmail-inbox" ? "Gmail inbox" : feature === "youtube-inbox" ? "YouTube comments" : "YouTube analytics"}</span></label>`).join("")}</div><label>Client secret<input type="password" name="clientSecret" autocomplete="new-password" maxlength="4096" minlength="8" spellcheck="false"${row.secretConfigured ? "" : " required"} placeholder="${row.secretConfigured ? "Leave blank to keep the saved secret" : "Enter the client secret"}"></label><p class="gm-provider-help">${row.secretConfigured ? "A secret is saved. Blank keeps it only for this exact app key, project and client ID. Changing that identity requires a new secret." : "The secret is sent once to encrypted server storage and is never returned here."}</p><button class="btn btn-quiet" type="button" data-gp-remove>Remove app</button></fieldset>`;
  }
  function paint(error = "", notice = "") {
    const restoreFocus = dialog.contains(document.activeElement);
    clearSecrets();
    const readOnly = !snapshot?.canEdit || snapshot?.managedByEnvironment || !snapshot?.encryptionReady || snapshot?.repairRequired;
    const rows = snapshot?.clients.length ? snapshot.clients : [{ key: "google-main", projectId: "", clientId: "", redirectUri: snapshot?.callbackUri || "", features: ["gmail-inbox"], secretConfigured: false }];
    dialog.innerHTML = `<header><div><p class="set-eyebrow">Platform owner setup</p><h2 id="gm-provider-title" tabindex="-1">Google app configuration</h2></div><button class="btn btn-quiet" type="button" data-gp-close aria-label="Close Google app configuration">Close</button></header><p>This is platform setup. Workspace owners connect their Google accounts afterward. Saving an app does not connect an account or enable sending.</p><p><a href="https://console.cloud.google.com/apis/credentials" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">Open Google Cloud credentials</a></p>${error ? `<p class="gm-error" role="alert">${esc(error)}</p>` : ""}${notice ? `<p role="status">${esc(notice)}</p>` : ""}
      ${!snapshot ? '<p role="status">Checking platform-owner access and saved app configuration…</p>' : `<form data-gp-form method="dialog" autocomplete="off"><fieldset${readOnly || busy ? " disabled" : ""}><legend class="gm-provider-sr">Google app settings</legend>${snapshot.repairRequired ? '<p class="gm-provider-notice">Saved Google configuration needs a server restart/review before editing or connecting.</p>' : snapshot.managedByEnvironment ? '<p class="gm-provider-notice">This configuration is managed by the server. It is read only here.</p>' : !snapshot.encryptionReady ? '<p class="gm-provider-notice">Private encryption setup must be completed on this server before editing.</p>' : !snapshot.canEdit ? '<p class="gm-provider-notice">Current platform-owner editing access is unavailable.</p>' : ""}<label class="gm-check"><input type="checkbox" name="enabled"${snapshot.enabled ? " checked" : ""}><span>Allow workspace Gmail connections</span></label><label class="gm-check"><input type="checkbox" name="youtubeEnabled"${snapshot.youtubeEnabled ? " checked" : ""}><span>Allow workspace YouTube connections</span></label><div data-gp-clients>${rows.map(rowHtml).join("")}</div>${!readOnly ? '<button class="btn" type="button" data-gp-add>Add another Google app</button>' : ""}<label class="gm-check gm-provider-attestation"><input type="checkbox" name="coverage"${snapshot.enabled || snapshot.youtubeEnabled ? " required" : ""}><span>I use dedicated Google Cloud projects for PhantomForce, and every OAuth client in each listed project is accounted for here.<small>Confirm this only after reviewing every client in Google Cloud. Unconfirmed coverage stays unknown and cannot enable workspace connections.</small></span></label>${snapshot.legacyCoverage === "complete-managed" ? '<p class="gm-provider-help">Coverage was previously confirmed. Confirm it again for these settings.</p>' : ""}${!readOnly ? '<button class="btn btn-primary" type="submit">Save platform configuration</button>' : ""}</fieldset></form>`}<footer><button class="btn btn-quiet" type="button" data-gp-refresh${busy ? " disabled" : ""}>Refresh saved configuration</button></footer>`;
    dialog.querySelector("[data-gp-close]").onclick = controller.close;
    dialog.querySelector("[data-gp-refresh]").onclick = () => void refresh();
    dialog.querySelectorAll("[data-gp-remove]").forEach(button => button.onclick = () => { const row = button.closest("[data-gp-client]"); row.querySelector('[type="password"]').value = ""; row.remove(); updateAddButton(); });
    dialog.querySelector("[data-gp-add]")?.addEventListener("click", () => { const container = dialog.querySelector("[data-gp-clients]"), count = container.childElementCount; if (count >= 20) return;
      container.insertAdjacentHTML("beforeend", rowHtml({ key: `google-${count + 1}`, projectId: "", clientId: "", redirectUri: snapshot.callbackUri, features: ["gmail-inbox"], secretConfigured: false }, -1));
      const added = container.lastElementChild; added.querySelector("legend").textContent = `Google app ${count + 1}`; added.querySelector("[data-gp-remove]").onclick = () => { added.querySelector('[type="password"]').value = ""; added.remove(); updateAddButton(); }; added.querySelector('input[name="key"]').focus(); updateAddButton(); });
    const form = dialog.querySelector("[data-gp-form]");
    form?.addEventListener("input", () => { const enabled = form.elements.enabled.checked || form.elements.youtubeEnabled.checked; form.elements.coverage.required = enabled;
      form.querySelectorAll("[data-gp-client]").forEach(fieldset => { const old = snapshot.clients[Number(fieldset.dataset.original)], password = fieldset.querySelector('[type="password"]');
        password.required = !old?.secretConfigured || ["key", "projectId", "clientId"].some(name => fieldset.querySelector(`[name="${name}"]`).value !== old[name]); }); });
    form?.addEventListener("submit", async event => {
      event.preventDefault(); if (busy || readOnly || !client.active()) return;
      const clients = [...form.querySelectorAll("[data-gp-client]")].map(fieldset => { const values = new FormData(); fieldset.querySelectorAll("input").forEach(input => { if (input.type !== "checkbox" || input.checked) values.append(input.name, input.value); });
        const client = Object.fromEntries(["key", "projectId", "clientId", "redirectUri"].map(name => [name, String(values.get(name) || "").trim()])); client.features = values.getAll("feature"); const secret = String(values.get("clientSecret") || ""); if (secret) client.clientSecret = secret; return client; });
      const body = { expectedRevision: snapshot.revision, enabled: form.elements.enabled.checked, youtubeEnabled: form.elements.youtubeEnabled.checked, legacyCoverage: form.elements.coverage.checked ? "complete-managed" : "unknown", clients };
      clearSecrets(); busy = true; form.querySelector("fieldset").disabled = true;
      try { const saved = await client.save(body); if (!client.active()) return; snapshot = saved; paint("", "Platform configuration saved. Connect workspace accounts separately."); options.onSaved?.(); }
      catch (error) { if (!client.active()) return; if (error.status === 409) { try { snapshot = await client.load(); } catch {} } paint(error.message + " Secrets were cleared; re-enter any changes before retrying."); }
      finally { clients.forEach(row => { delete row.clientSecret; }); if (client.active()) { busy = false; const fieldset = dialog.querySelector("form > fieldset"); if (fieldset) fieldset.disabled = !snapshot.canEdit || snapshot.managedByEnvironment || !snapshot.encryptionReady || snapshot.repairRequired; dialog.querySelector('[role="alert"], [role="status"]')?.focus?.(); } }
    });
    updateAddButton();
    if (restoreFocus) { const target = dialog.querySelector('[role="alert"], [role="status"], #gm-provider-title'); target?.setAttribute("tabindex", "-1"); target?.focus({ preventScroll: true }); }
  }
  function updateAddButton() { const button = dialog.querySelector("[data-gp-add]"); if (button) button.disabled = dialog.querySelectorAll("[data-gp-client]").length >= 20; }
  async function refresh() { if (busy || !client.active()) return; clearSecrets(); paint(); try { const data = await client.load(); if (client.active()) { snapshot = data; paint(); } } catch (error) { if (client.active()) paint(error.message); } }
  dialog.addEventListener("cancel", event => { event.preventDefault(); controller.close(); }); dialog.addEventListener("close", controller.close);
  paint(); dialog.showModal(); dialog.querySelector("#gm-provider-title").focus(); void refresh(); return controller;
}
