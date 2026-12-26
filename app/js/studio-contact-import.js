import { applyChicagoShotsCrmImport, previewChicagoShotsCrmImport } from "./orgs.js?v=phantom-live-20261226-449";
import { projectOwnerEscape as escapeHtml } from "./project-owner-client.js?v=phantom-live-20261226-449";

function clean(value, limit) {
  return typeof value === "string" ? value.trim().replace(/[\u0000-\u001f\u007f]/gu, " ").replace(/\s+/gu, " ").slice(0, limit) : "";
}

export function studioContactCrmImportRow(source) {
  const id = clean(source?.id, 180);
  const name = clean(source?.name, 160);
  const organization = clean(source?.organization, 180);
  if (!id || !name || name === "Unnamed source contact") throw new Error("This source record needs a real contact name before it can be added to CRM.");
  const stage = clean(source.stage, 160);
  const readiness = clean(source.readiness, 200);
  const role = clean(source.role, 200);
  const sport = clean(source.sport, 160);
  const location = [clean(source.city, 120), clean(source.state, 80)].filter(Boolean).join(", ");
  const previouslyContacted = /\b(outreach|contacted|sent|follow.?up|engaged|reply)\b/iu.test(stage);
  const notes = [
    `Imported from NexProspex CRM source record ${id}.`,
    stage ? `Source stage: ${stage}.` : "Source stage: not supplied.",
    readiness ? `Source readiness: ${readiness}.` : "Source readiness: not supplied.",
    [role, sport, location].filter(Boolean).join(" · ") || "",
    "No estimated opportunity value was copied into CRM value. Review the source history before contacting; this import sends nothing.",
  ].filter(Boolean).join("\n");
  return {
    name,
    organization,
    email: clean(source.email, 200),
    phone: "",
    status: previouslyContacted ? "follow-up" : "new",
    type: "prospect",
    value: 0,
    nextStep: previouslyContacted
      ? "Review source outreach history before any follow-up."
      : "Review source details and decide whether this contact fits.",
    notes,
    source: "NexProspex CRM",
    website: clean(source.website, 400),
    socials: clean(source.instagram, 300) ? { instagram: clean(source.instagram, 300) } : {},
    tags: ["NexProspex import"],
    crmStage: "Prospect",
  };
}

export function createStudioContactImporter(root, options = {}) {
  let disposed = false;
  let pendingId = "";
  const reviews = new Map();
  const states = new Map();
  const active = () => !disposed && (options.isActive?.() ?? true);
  const canImport = () => active() && Boolean(options.canImport?.());
  const stateFor = id => states.get(id) || null;

  function controls(source) {
    if (!options.canImport?.()) return "";
    const state = stateFor(source.id);
    const busy = pendingId === source.id;
    const label = busy ? "Checking…"
      : state?.kind === "review" ? "Confirm add as prospect"
        : state?.kind === "saved" ? "Added to CRM"
          : state?.kind === "existing" ? "Already in CRM"
            : "Review CRM import";
    const disabled = busy || state?.kind === "saved" || state?.kind === "existing";
    const message = state?.message || "";
    return `<div class="studio-source-import"><button class="business-button" type="button" data-studio-import="${escapeHtml(source.id)}" ${disabled ? "disabled" : ""}>${label}</button><span role="status" data-studio-import-status>${escapeHtml(message)}</span></div>`;
  }

  function replaceControls(details, source) {
    const current = details?.querySelector(".studio-source-import");
    if (!current) return;
    const template = details.ownerDocument.createElement("template");
    template.innerHTML = controls(source);
    current.replaceWith(template.content.firstElementChild || details.ownerDocument.createElement("span"));
  }

  async function review(details, source) {
    pendingId = source.id;
    states.set(source.id, { kind: "checking", message: "Checking for an existing ChicagoShots CRM record…" });
    replaceControls(details, source);
    try {
      const row = studioContactCrmImportRow(source);
      const result = await previewChicagoShotsCrmImport([row], { scope: options.scope });
      if (!active()) return;
      pendingId = "";
      if (!result.ok) {
        states.set(source.id, { kind: "error", message: result.status === 401 || result.status === 403
          ? "Current ChicagoShots owner access is required."
          : "Could not verify this CRM import. Refresh the CRM and review again." });
      } else if (result.rows[0]?.status !== "new") {
        states.set(source.id, { kind: "existing", message: "A matching contact is already in the editable ChicagoShots CRM. Nothing was copied." });
      } else {
        reviews.set(source.id, { row, preview: result });
        states.set(source.id, { kind: "review", message: "Ready to add as a prospect. The source stays read-only; no outreach or estimated revenue is copied." });
      }
    } catch (error) {
      if (!active()) return;
      pendingId = "";
      states.set(source.id, { kind: "error", message: error instanceof Error ? error.message : "Could not review this CRM import." });
    }
    replaceControls(details, source);
  }

  async function apply(details, source, reviewState) {
    pendingId = source.id;
    states.set(source.id, { kind: "checking", message: "Saving the reviewed prospect…" });
    replaceControls(details, source);
    try {
      const result = await applyChicagoShotsCrmImport([reviewState.row], reviewState.preview, { scope: options.scope });
      if (!active()) return;
      pendingId = "";
      reviews.delete(source.id);
      if (result.ok && result.created === 1 && result.skipped === 0) {
        states.set(source.id, { kind: "saved", message: "Saved as a prospect in the editable ChicagoShots CRM. Open the CRM to review its history or mark it as a client." });
        try { options.onImported?.(); } catch {}
      } else if (result.ok && result.created === 0 && result.skipped === 1) {
        states.set(source.id, { kind: "existing", message: "A matching CRM contact already exists. Nothing new was copied." });
      } else {
        states.set(source.id, { kind: "error", message: "The save could not be confirmed. Refresh the CRM before retrying." });
      }
    } catch {
      if (!active()) return;
      pendingId = "";
      reviews.delete(source.id);
      states.set(source.id, { kind: "error", message: "The save could not be confirmed. Refresh the CRM before retrying." });
    }
    replaceControls(details, source);
  }

  const onClick = event => {
    const button = event.target?.closest?.("[data-studio-import]");
    if (!button || !root.contains(button) || !canImport() || pendingId) return;
    const id = button.getAttribute("data-studio-import");
    const details = button.closest("details[data-studio-contact]");
    const source = options.getContact?.(id);
    if (!id || !details || !source || source.id !== id) return;
    event.preventDefault();
    const reviewState = reviews.get(id);
    if (reviewState) void apply(details, source, reviewState);
    else void review(details, source);
  };

  root.addEventListener("click", onClick);
  return {
    controls,
    destroy() {
      if (disposed) return;
      disposed = true;
      root.removeEventListener("click", onClick);
      reviews.clear();
      states.clear();
      pendingId = "";
    },
  };
}
