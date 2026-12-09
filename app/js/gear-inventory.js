const categories = [
  { id: "pc", name: "PC & workstation", symbol: "▣" },
  { id: "film", name: "Camera & lenses", symbol: "◉" },
  { id: "lighting", name: "Lighting & grip", symbol: "✶" },
  { id: "audio", name: "Audio", symbol: "♫" },
  { id: "rigging", name: "Rigs & support", symbol: "⬡" },
  { id: "power-media", name: "Batteries & media", symbol: "▰" },
  { id: "props", name: "Props & sets", symbol: "◇" },
  { id: "other", name: "Other gear", symbol: "□" },
  { id: "uncategorized", name: "Uncategorized", symbol: "⊡" },
];
const categoryMap = new Map(categories.map((category, index) => [category.id, { ...category, index }]));
const statusLabels = new Map([
  ["draft", "Unconfirmed"],
  ["available", "Available"],
  ["reserved", "Reserved"],
  ["checked-out", "Checked out"],
  ["maintenance", "Maintenance"],
  ["retired", "Retired"],
]);
const pageSize = 24;
const esc = value => String(value ?? "").replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
const categoryFor = record => categoryMap.get(record.metadata?.gearCategory) || categoryMap.get("uncategorized");

function quantityFor(metadata) {
  const value = metadata?.gearQuantity === undefined ? metadata?.quantity : metadata.gearQuantity;
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function options(entries, value) {
  return [...entries].map(([id, label]) => `<option value="${esc(id)}"${value === id ? " selected" : ""}>${esc(label)}</option>`).join("");
}

function gearCard(record, canManage) {
  const category = categoryFor(record);
  const { assetTag, location, checkoutTo } = record.metadata || {};
  const quantity = quantityFor(record.metadata);
  const details = [
    ["Location", location],
    ["Assigned to", checkoutTo],
    ["Asset tag", assetTag],
    ["Return / service date", record.due],
  ].filter(([, value]) => value);
  const status = statusLabels.has(record.status) ? record.status : "draft";
  return `<article class="pf-gear-card" data-business-record="${esc(record.id)}" data-gear-category="${category.id}">
    <header>
      <span class="pf-gear-symbol" aria-hidden="true">${category.symbol}</span>
      <span class="pf-gear-status" data-gear-status="${status}">${statusLabels.get(status)}</span>
    </header>
    <h3>${esc(record.title)}</h3>
    ${quantity !== null ? `<p class="pf-gear-quantity">${quantity.toLocaleString()} ${quantity === 1 ? "unit" : "units"}</p>` : ""}
    ${details.length ? `<dl>${details.map(([label, value]) => `<div><dt>${label}</dt><dd>${esc(value)}</dd></div>`).join("")}</dl>` : ""}
    ${record.notes ? `<details class="pf-gear-notes"><summary>Equipment notes</summary><p>${esc(record.notes)}</p></details>` : ""}
    ${record.localDraft ? '<small>Local draft</small>' : ""}
    ${canManage ? `<button class="business-button business-button-small" type="button" data-edit-record="${esc(record.id)}" aria-label="Edit ${esc(record.title)}">Edit item</button>` : ""}
  </article>`;
}

export async function readGearImport(file) {
  if (file.size > 512 * 1024) throw new Error("Choose a JSON file smaller than 512 KB.");
  let rows;
  try { rows = JSON.parse((await file.text()).replace(/^\ufeff/u, "")); }
  catch { throw new Error("Choose a valid gear inventory JSON file."); }
  if (!Array.isArray(rows) || rows.length < 1 || rows.length > 50) {
    throw new Error("Include between 1 and 50 gear records in the file.");
  }
  return rows.map((row, index) => {
    const fields = row?.metadata;
    const quantity = fields?.gearQuantity;
    const status = row?.status === undefined ? "draft" : row.status;
    if (row?.kind !== "gear" || typeof row.title !== "string" || !row.title.trim() || row.title.trim().length > 180
      || !categoryMap.has(fields?.gearCategory) || !statusLabels.has(status)
      || (quantity != null && (!Number.isInteger(quantity) || quantity < 0 || quantity > 1_000_000))) {
      throw new Error(`Check the equipment name, category, status and quantity on row ${index + 1}.`);
    }
    const { confirmed, ...record } = row;
    return { confirmed: confirmed === true, record };
  });
}

function renderGearImport(preview) {
  if (!preview) return "";
  const selected = preview.selected.size;
  return `<section class="pf-gear-breakdown pf-gear-import" aria-labelledby="pf-gear-import-heading">
    <header><h2 id="pf-gear-import-heading">Import gear</h2><button class="business-button" type="button" data-gear-import-close ${preview.busy ? "disabled" : ""}>Close</button></header>
    <form data-gear-import-form aria-busy="${preview.busy || preview.reading}">
      <label>Gear inventory JSON<input type="file" accept=".json,application/json" data-gear-import-file ${preview.busy ? "disabled" : ""}></label>
      ${preview.filename ? `<p>${esc(preview.filename)}</p>` : ""}
      ${preview.error ? `<p role="alert">${esc(preview.error)}</p>` : ""}
      ${preview.reading ? '<p role="status">Checking file…</p>' : ""}
      ${preview.rows.length ? `<fieldset><legend>Items to add</legend>
        ${preview.rows.map(({ confirmed, record }, index) => `<label class="pf-gear-import-row">
          <input type="checkbox" name="gearImportRow" value="${index}" ${preview.selected.has(index) ? "checked" : ""} ${preview.busy ? "disabled" : ""}>
          <span><strong>${esc(record.title)}</strong><small>${categoryFor(record).name} · ${confirmed ? "Confirmed in source" : "Review ownership"}</small></span>
        </label>`).join("")}
      </fieldset><button class="business-button business-button-primary" type="submit" ${selected && !preview.busy ? "" : "disabled"}>${preview.busy ? "Importing…" : `Import ${selected}${selected === 1 ? " item" : " items"}`}</button>` : ""}
    </form>
  </section>`;
}

export function gearMatches(records, { search, filter, gearCategory }) {
  const query = search.trim().toLowerCase();
  return records.filter(record => {
    const { assetTag, location, checkoutTo } = record.metadata || {};
    const category = categoryFor(record);
    return (filter === "all" || record.status === filter)
      && (gearCategory === "all" || category.id === gearCategory)
      && (!query || [record.title, category.name, record.notes, assetTag, location, checkoutTo].join(" ").toLowerCase().includes(query));
  }).sort((a, b) => categoryFor(a).index - categoryFor(b).index || a.title.localeCompare(b.title));
}

export function gearPageFor(records, id) {
  const index = records.findIndex(record => record.id === id);
  return index === -1 ? 1 : Math.floor(index / pageSize) + 1;
}

export function renderGearInventory(records, state, { canRefresh }) {
  const ready = state.status === "ready";
  const matches = ready ? gearMatches(records, state) : [];
  const pages = Math.max(1, Math.ceil(matches.length / pageSize));
  state.page = Math.min(state.page, pages);
  const page = matches.slice((state.page - 1) * pageSize, state.page * pageSize);
  const counts = new Map(categories.map(category => [category.id, 0]));
  for (const record of records) {
    const id = categoryFor(record).id;
    counts.set(id, counts.get(id) + 1);
  }
  const visibleCategories = categories.filter(category => category.id !== "uncategorized" || counts.get(category.id) > 0 || state.gearCategory === category.id);
  const chartMax = Math.max(1, ...counts.values());
  const metrics = [
    ["Saved items", records.length],
    ["Available", records.filter(record => record.status === "available").length],
    ["Reserved / out", records.filter(record => ["reserved", "checked-out"].includes(record.status)).length],
    ["Maintenance", records.filter(record => record.status === "maintenance").length],
  ];
  return `<section class="pf-gear" aria-labelledby="pf-gear-heading">
    <header class="pf-gear-header">
      <h1 id="pf-gear-heading">Gear inventory</h1>
      <div class="pf-gear-actions">
        ${canRefresh ? `<button class="business-button" type="button" data-gear-refresh${state.status === "loading" ? " disabled" : ""}>Refresh</button>` : ""}
        ${canRefresh && state.canManage && ready && !state.gearImport ? '<button class="business-button" type="button" data-gear-import-open>Import JSON</button>' : ""}
        ${state.canManage && ready ? '<button class="business-button business-button-primary" type="button" data-new-business-work>Add item</button>' : ""}
      </div>
    </header>
    ${ready && state.canManage ? renderGearImport(state.gearImport) : ""}
    <dl class="pf-gear-metrics">${metrics.map(([label, value]) => `<div><dt>${label}</dt><dd>${ready ? value.toLocaleString() : "—"}</dd></div>`).join("")}</dl>
    ${ready ? `<section class="pf-gear-breakdown" aria-labelledby="pf-gear-breakdown-heading">
      <header><h2 id="pf-gear-breakdown-heading">Inventory by category</h2><button class="business-button business-button-small" type="button" data-gear-filter="all" aria-pressed="${state.gearCategory === "all"}">All gear</button></header>
      <div class="pf-gear-categories">${visibleCategories.map(category => `<button type="button" class="pf-gear-category" data-gear-filter="${category.id}" aria-pressed="${state.gearCategory === category.id}">
        <span class="pf-gear-symbol" aria-hidden="true">${category.symbol}</span>
        <span>${category.name}</span>
        <strong>${counts.get(category.id).toLocaleString()}</strong>
        <span class="pf-gear-track" aria-hidden="true"><span style="--gear-bar:${100 * counts.get(category.id) / chartMax}%"></span></span>
      </button>`).join("")}</div>
    </section>
    <div class="pf-gear-filters">
      <label><span class="business-sr-only">Search equipment</span><input type="search" placeholder="Search gear, asset tags, or locations" value="${esc(state.search)}" data-business-search></label>
      <label><span class="business-sr-only">Filter by equipment status</span><select data-business-filter>${options([["all", "All statuses"], ...statusLabels], state.filter)}</select></label>
    </div>
    ${page.length ? `<div class="pf-gear-groups">${categories.map(category => {
      const group = page.filter(record => categoryFor(record).id === category.id);
      if (!group.length) return "";
      return `<section class="pf-gear-group" aria-labelledby="pf-gear-${category.id}"><h2 id="pf-gear-${category.id}">${category.name}</h2><div class="pf-gear-cards">${group.map(record => gearCard(record, state.canManage)).join("")}</div></section>`;
    }).join("")}</div>` : `<div class="pf-gear-empty"><h2>${records.length ? "No matching gear" : "No saved gear yet"}</h2>${state.canManage && !records.length ? '<button class="business-button business-button-primary" type="button" data-new-business-work>Add your first item</button>' : ""}</div>`}
    ${pages > 1 ? `<footer class="business-record-pagination"><span>${(state.page - 1) * pageSize + 1}–${Math.min(state.page * pageSize, matches.length)} of ${matches.length}</span><div><button class="business-button" type="button" data-business-page="prev"${state.page <= 1 ? " disabled" : ""}>Previous</button><button class="business-button" type="button" data-business-page="next"${state.page >= pages ? " disabled" : ""}>Next</button></div></footer>` : ""}
    ` : state.status === "loading" ? '<div class="pf-gear-empty" role="status">Loading inventory…</div>' : ""}
  </section>`;
}

export function renderGearEditorFields(record) {
  const metadata = record.metadata || {};
  return `<input type="hidden" name="kind" value="gear">
    <label class="business-form-wide">Item name<input name="title" required maxlength="180" value="${esc(record.title)}" placeholder="Equipment name and model"></label>
    <label>Category<select name="gearCategory">${options(categories.map(category => [category.id, category.name]), categoryFor(record).id)}</select></label>
    <label>Status<select name="gearStatus">${options(statusLabels, record.status)}</select></label>
    <label>Quantity<input name="gearQuantity" type="number" min="0" max="1000000" step="1" value="${esc(quantityFor(metadata))}" placeholder="If counted"></label>
    <label>Asset tag<input name="assetTag" maxlength="120" value="${esc(metadata.assetTag)}"></label>
    <label>Stored at<input name="location" maxlength="180" value="${esc(metadata.location)}"></label>
    <label>Assigned to<input name="checkoutTo" maxlength="180" value="${esc(metadata.checkoutTo)}"></label>
    <label>Return / service date<input name="due" type="date" value="${esc(String(record.due || "").slice(0, 10))}"></label>
    <label class="business-form-wide">Equipment notes<textarea name="notes" rows="4" maxlength="6000" placeholder="Condition, specs, included accessories">${esc(record.notes)}</textarea></label>`;
}

export function gearEditorMetadata(form, previous) {
  const metadata = { ...previous };
  for (const key of ["gearCategory", "assetTag", "location", "checkoutTo"]) {
    metadata[key] = String(form.get(key) || "").trim();
  }
  const quantity = form.get("gearQuantity");
  metadata.gearQuantity = quantity === "" ? null : Number(quantity);
  return metadata;
}
