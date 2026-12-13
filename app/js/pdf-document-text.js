const PDF_ASSETS = "../vendor/pdfjs-6.5.438/";
const MAX_PAGES = 20;
const MAX_ITEMS = 12_000;
const MAX_TEXT = 20_000;
const READ_TIMEOUT_MS = 12_000;

const standaloneLabels = new Map([
  ["bill to", "Bill to"], ["billed to", "Bill to"],
  ["issued", "Issue date"], ["issued on", "Issue date"], ["issue date", "Issue date"], ["invoice date", "Issue date"],
  ["due", "Due date"], ["due date", "Due date"], ["payment due", "Due date"],
  ["currency", "Currency"], ["invoice currency", "Currency"],
  ["invoice #", "Invoice #"], ["invoice no", "Invoice #"], ["invoice number", "Invoice #"],
]);

function pageRows(items) {
  const ordered = items.map(item => ({
    text: item.str.trim(),
    startsWithSpace: /^\s/u.test(item.str),
    endsWithSpace: /\s$/u.test(item.str),
    x: item.transform[4],
    y: item.transform[5],
    width: item.width,
    height: item.height,
  })).filter(item => item.text && [item.x, item.y, item.width, item.height].every(Number.isFinite))
    .sort((a, b) => b.y - a.y || a.x - b.x);

  const rows = [];
  for (const item of ordered) {
    const row = rows.at(-1);
    if (row && Math.abs(row.y - item.y) <= 2.5) row.items.push(item);
    else rows.push({ y: item.y, items: [item] });
  }
  return rows.map(row => {
    const groups = [];
    for (const item of row.items.sort((a, b) => a.x - b.x)) {
      const prev = groups.at(-1);
      const gap = prev && item.x - prev.right;
      if (prev && gap <= Math.max(15, item.height * 1.65)) {
        const separator = gap > 0.6 || prev.endsWithSpace || item.startsWithSpace ? " " : "";
        prev.text += separator + item.text;
        prev.right = Math.max(prev.right, item.x + item.width);
        prev.endsWithSpace = item.endsWithSpace;
      } else groups.push({ text: item.text, x: item.x, right: item.x + item.width, y: item.y, endsWithSpace: item.endsWithSpace });
    }
    return groups;
  });
}

function pdfPageLines(items) {
  const rows = pageRows(items);
  const lines = [];
  let inItems = false;
  for (const [index, groups] of rows.entries()) {
    const remaining = groups.filter(group => !group.used);
    const values = remaining.map(group => group.text);
    const joined = values.join(" ");

    if (/^(?:description|item|service)\s+(?:qty\.?|quantity)\s+(?:unit (?:price|rate)|rate|price)\s+(?:amount|total|line total)$/iu.test(joined)) {
      inItems = true;
      continue;
    }
    if (/^(?:grand total|invoice total|total|subtotal|tax|vat|gst|discount|balance due|amount due)\b/iu.test(joined)) {
      inItems = false;
      lines.push(joined);
    } else if (inItems && values.length === 4 && /^\d+(?:\.\d{1,2})?$/u.test(values[1])) {
      lines.push(values.join(" | "));
    } else if (!inItems) {
      for (const group of remaining) {
        const label = standaloneLabels.get(group.text.toLowerCase().replace(/[:.]$/u, ""));
        const next = label && rows[index + 1]?.find(candidate => !candidate.used &&
          group.y - candidate.y <= 35 && Math.abs(candidate.x - group.x) <= 4);
        if (next && !standaloneLabels.has(next.text.toLowerCase().replace(/[:.]$/u, "")) &&
            !/^(?:invoice|issued?|due|bill(?:ed)? to|currency|total|description)(?:\b|:)/iu.test(next.text)) {
          lines.push(label + ": " + next.text);
          next.used = true;
        } else lines.push(group.text);
      }
    }
  }
  return lines;
}

async function readPageItems(page, budget) {
  const reader = page.streamTextContent().getReader();
  const items = [];
  let finished = false;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) {
        finished = true;
        return items;
      }
      for (const item of chunk.value.items) {
        if (typeof item.str !== "string" || !item.str.trim()) continue;
        budget.items -= 1;
        budget.text -= item.str.length + 1;
        if (budget.items < 0 || budget.text < 0) return null;
        items.push(item);
      }
    }
  } finally {
    if (!finished) void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export async function readPdfDocumentText(file) {
  let loading;
  let timer;
  let timedOut = false;
  const read = async () => {
    const pdfjs = await import(PDF_ASSETS + "pdf.min.mjs");
    pdfjs.GlobalWorkerOptions.workerSrc = new URL(PDF_ASSETS + "pdf.worker.min.mjs", import.meta.url).href;
    const data = new Uint8Array(await file.arrayBuffer());
    if (timedOut) return { text: "", status: "limit" };
    loading = pdfjs.getDocument({
      data, useWasm: false, useSystemFonts: false, disableFontFace: true, enableXfa: false, useWorkerFetch: false,
    });
    const doc = await loading.promise;
    if (doc.numPages > MAX_PAGES) return { text: "", status: "limit" };
    const budget = { items: MAX_ITEMS, text: MAX_TEXT };
    const lines = [];
    for (let number = 1; number <= doc.numPages; number += 1) {
      const page = await doc.getPage(number);
      const items = await readPageItems(page, budget);
      page.cleanup();
      if (!items) return { text: "", status: "limit" };
      lines.push(...pdfPageLines(items));
    }
    const text = lines.join("\n").trim();
    return text ? { text, status: "ready" } : { text: "", status: "no-text" };
  };

  try {
    return await Promise.race([read(), new Promise(resolve => {
      timer = setTimeout(() => {
        timedOut = true;
        resolve({ text: "", status: "limit" });
      }, READ_TIMEOUT_MS);
    })]);
  } catch (error) {
    return { text: "", status: error?.name === "PasswordException" ? "password" : "unreadable" };
  } finally {
    clearTimeout(timer);
    if (loading) void loading.destroy().catch(() => {});
  }
}
