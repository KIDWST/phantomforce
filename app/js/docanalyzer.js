/* PhantomBot file analysis — reads dropped/attached photos and documents on
   the client and produces a real, honest analysis with no external calls:
   images get a canvas-based visual read (size, palette, brightness, whether it
   looks like a document/receipt); text documents get extracted and run through
   a receipt/invoice parser that pulls out vendor, date, totals, and line items
   so PhantomBot can offer to turn them into an invoice or expense. When a
   vision model is connected server-side, the image data URL is also sent for a
   richer description (see phantomai.js) — this module is the always-works base. */

const TEXTUAL = /\.(txt|csv|tsv|md|markdown|json|log|html?|xml|yml|yaml|rtf|ics|vcf)$/i;
const TEXT_MIME = /^(text\/|application\/(json|xml|csv|x-yaml|rtf|xhtml))/i;

export function fileKind(file) {
  const type = file.type || "";
  const name = file.name || "";
  if (type.startsWith("image/")) return "image";
  if (type === "application/pdf" || /\.pdf$/i.test(name)) return "pdf";
  if (TEXT_MIME.test(type) || TEXTUAL.test(name)) return "text";
  if (/^video\//.test(type)) return "video";
  if (/\.(docx?|pages)$/i.test(name)) return "doc";
  if (/\.(xlsx?|numbers)$/i.test(name)) return "sheet";
  return "other";
}

export function readAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(new Error("read failed"));
    r.readAsDataURL(file);
  });
}
export function readAsText(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result || ""));
    r.onerror = () => reject(new Error("read failed"));
    r.readAsText(file);
  });
}
function readAsArrayBuffer(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(new Error("read failed"));
    r.readAsArrayBuffer(file);
  });
}

export function humanSize(bytes) {
  const b = Number(bytes) || 0;
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(0)} KB`;
  return `${(b / 1024 / 1024).toFixed(1)} MB`;
}

/* ---- image analysis (canvas) --------------------------------------------- */
function loadImage(dataUrl) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("image decode failed"));
    img.src = dataUrl;
  });
}
function colorName(r, g, b) {
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  if (max - min < 24) return max > 200 ? "white/light" : max < 60 ? "black/dark" : "gray";
  if (r >= g && r >= b) return g > 150 && b < 120 ? "orange/gold" : "red/warm";
  if (g >= r && g >= b) return "green";
  return r > 150 ? "purple/pink" : "blue/cool";
}
export async function analyzeImage(dataUrl) {
  const img = await loadImage(dataUrl);
  const W = img.naturalWidth || img.width, H = img.naturalHeight || img.height;
  const c = document.createElement("canvas");
  const s = 48;
  c.width = s; c.height = s;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, s, s);
  let data;
  try { data = ctx.getImageData(0, 0, s, s).data; } catch { data = null; }
  let brightness = 0, count = 0;
  const buckets = {};
  let darkPixels = 0, lightPixels = 0;
  if (data) {
    for (let i = 0; i < data.length; i += 4) {
      const r = data[i], g = data[i + 1], b = data[i + 2];
      const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      brightness += lum; count++;
      if (lum < 70) darkPixels++; else if (lum > 190) lightPixels++;
      const key = `${Math.round(r / 48)}-${Math.round(g / 48)}-${Math.round(b / 48)}`;
      buckets[key] = (buckets[key] || { n: 0, r: 0, g: 0, b: 0 });
      buckets[key].n++; buckets[key].r += r; buckets[key].g += g; buckets[key].b += b;
    }
  }
  const avgLum = count ? brightness / count : 128;
  const palette = Object.values(buckets).sort((a, b) => b.n - a.n).slice(0, 4)
    .map((x) => colorName(Math.round(x.r / x.n), Math.round(x.g / x.n), Math.round(x.b / x.n)));
  const uniquePalette = [...new Set(palette)];
  // document heuristic: mostly light with pockets of dark (text) and low color variety
  const docLike = count ? (lightPixels / count > 0.5 && darkPixels / count > 0.04 && uniquePalette.length <= 3) : false;
  const orientation = W > H * 1.2 ? "landscape" : H > W * 1.2 ? "portrait" : "square";
  return {
    width: W, height: H, orientation,
    brightness: avgLum > 175 ? "bright" : avgLum < 80 ? "dark" : "balanced",
    palette: uniquePalette,
    docLike,
    megapixels: ((W * H) / 1e6).toFixed(1),
  };
}

/* ---- receipt / invoice text parser --------------------------------------- */
const AMOUNT_RE = /(?:(\$|€|£|usd|eur|gbp)\s*)?(\d{1,3}(?:,\d{3})+(?:\.\d{2})?|\d+\.\d{2})/gi;
const CURRENCY_MAP = { "$": "USD", "€": "EUR", "£": "GBP", usd: "USD", eur: "EUR", gbp: "GBP" };

export function parseDocument(text = "") {
  const clean = String(text).replace(/\r\n/g, "\n").trim();
  const lines = clean.split("\n").map((l) => l.trim()).filter(Boolean);
  const lower = clean.toLowerCase();

  const amounts = [];
  let m; AMOUNT_RE.lastIndex = 0;
  while ((m = AMOUNT_RE.exec(clean))) {
    const val = Number(m[2].replace(/,/g, ""));
    if (val > 0) amounts.push({ val, currency: CURRENCY_MAP[(m[1] || "$").toLowerCase()] || "USD", index: m.index });
  }
  const currency = amounts[0]?.currency || "USD";

  // total: an amount on a line mentioning total/amount due/balance; else the max
  let total = 0;
  for (const line of lines) {
    if (/\b(total|amount due|balance due|grand total|amount payable)\b/i.test(line)) {
      const a = [...line.matchAll(AMOUNT_RE)].map((x) => Number(x[2].replace(/,/g, ""))).filter(Boolean);
      if (a.length) total = Math.max(total, Math.max(...a));
    }
  }
  if (!total && amounts.length) total = Math.max(...amounts.map((a) => a.val));

  // date
  const dateMatch = clean.match(/\b(\d{4}-\d{2}-\d{2})\b/) || clean.match(/\b(\d{1,2}[/-]\d{1,2}[/-]\d{2,4})\b/) ||
    clean.match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d{1,2},?\s+\d{4}\b/i);
  const dateText = dateMatch ? dateMatch[0] : "";

  // vendor: first meaningful line (skip lines that are just numbers/dates)
  const vendor = lines.find((l) => l.length > 2 && !/^[\d\s$.,/-]+$/.test(l) && !AMOUNT_RE.test(l)) || lines[0] || "";
  AMOUNT_RE.lastIndex = 0;

  // line items: lines that contain an amount and some description
  const lineItems = [];
  for (const line of lines) {
    if (/\b(total|subtotal|tax|amount due|balance|change|cash|card|tip)\b/i.test(line)) continue;
    const a = [...line.matchAll(AMOUNT_RE)];
    if (!a.length) continue;
    const price = Number(a[a.length - 1][2].replace(/,/g, ""));
    const desc = line.replace(AMOUNT_RE, "").replace(/[x×@]\s*\d+/gi, "").replace(/\s{2,}/g, " ").replace(/[-–—:]+$/, "").trim();
    if (price > 0 && desc.length >= 2 && desc.length < 80) lineItems.push({ description: desc, quantity: 1, unitPrice: price });
    if (lineItems.length >= 20) break;
  }

  const isInvoiceLike = /\b(invoice|receipt|bill|total|subtotal|amount due|qty|quantity|unit price|balance due)\b/i.test(lower) && total > 0;
  const taxMatch = lower.match(/\b(?:tax|vat|gst)\b[^\n]*?(\d+(?:\.\d+)?)\s*%/);
  const taxRatePct = taxMatch ? Number(taxMatch[1]) : 0;

  return { vendor, dateText, total, currency, lineItems, isInvoiceLike, taxRatePct, lineCount: lines.length, charCount: clean.length };
}

const INVOICE_NUMBER = /^invoice\s*(?:number\b|no\.?(?=[\s:]|$)|#)/iu;
const INVOICE_ISSUE_DATE = /^(?:issue(?:d)? date|invoice date|date issued|issued on)\b/iu;
const INVOICE_DUE_DATE = /^(?:due date|payment due(?: date)?|due on)\b/iu;
const INVOICE_RECIPIENT = /^(?:bill(?:ed)? to)\b/iu;
const INVOICE_CURRENCY = /^(?:invoice currency|currency)\b/iu;
const INVOICE_TOTAL = /^(?:(?:grand|invoice) )?total(?: amount)?(?=\s*$|\s*:|\s+(?:[a-z]{3}\s+)?[$€£¥-]?\s*\d)/iu;
const INVOICE_TAX = /^(?:tax(?: rate)?|vat(?: rate)?|gst(?: rate)?)(?=\s*$|\s*:|\s+\d)/iu;
const INVOICE_HEADING = /^(?:(?:tax|commercial) )?invoice\s*:?\s*$/iu;
const OTHER_FINANCIAL_HEADING = /^(?:(?:payment|purchase|sales|tax) )?receipt\b|^(?:(?:sales|price) )?(?:quote|estimate)\b|^(?:pro forma invoice|credit note|order confirmation)\b/iu;
const INVOICE_LINE_METADATA = /^(?:invoice|bill(?:ed)? to|ship to|client|customer|from|vendor|seller|address|phone|e-?mail|date|issued|payment|paid|receipt|reference|order|purchase order|p\.?o\.?|currency|terms|total|subtotal|balance|amount due|tax|gst|vat|discount|change|deposit|cash|card|remit|bank|thank you)\b/iu;
const safeReviewText = /^[^\p{Cc}\p{Cf}]+$/u;
const monthNames = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ");
const currencyCodes = new Set(typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("currency") : ["USD", "CAD", "EUR", "GBP"]);
const maxInvoiceMinor = 100_000_000_000;

function labeledInvoiceValues(lines, label) {
  return lines.flatMap((line, index) => {
    const match = label.exec(line);
    if (!match) return [];
    const value = line.slice(match[0].length).replace(/^\s*[:,#]?\s*/u, "").trim();
    return [value || lines[index + 1] || ""];
  });
}

function oneInvoiceValue(values, parse) {
  const parsed = values.map(parse);
  return parsed.length && parsed.every(value => value != null && value !== "" && value === parsed[0]) ? parsed[0] : null;
}

function invoiceDate(value) {
  const validDate = (year, month, day) => {
    if (year === "0000") return null;
    const normalized = [year, String(month).padStart(2, "0"), String(day).padStart(2, "0")].join("-");
    const date = new Date(normalized + "T00:00:00Z");
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === normalized ? normalized : null;
  };
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(value);
  if (iso) return validDate(iso[1], iso[2], iso[3]);
  const numeric = /^(\d{1,2})[./-](\d{1,2})[./-](\d{4})$/u.exec(value);
  if (numeric) {
    const first = validDate(numeric[3], numeric[1], numeric[2]);
    const second = validDate(numeric[3], numeric[2], numeric[1]);
    return first && second && first !== second ? null : first || second;
  }
  const monthFirst = /^([a-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})$/iu.exec(value);
  const dayFirst = /^(\d{1,2})\s+([a-z]{3,9})\.?\s+(\d{4})$/iu.exec(value);
  if (!monthFirst && !dayFirst) return null;
  const name = (monthFirst?.[1] ?? dayFirst[2]).toLowerCase();
  const month = monthNames.indexOf(name.slice(0, 3)) + 1;
  const fullMonth = month && new Intl.DateTimeFormat("en", { month: "long", timeZone: "UTC" })
    .format(new Date(Date.UTC(2000, month - 1)));
  if (!month || ![monthNames[month - 1], fullMonth.toLowerCase(), ...(month === 9 ? ["sept"] : [])].includes(name)) return null;
  return validDate(monthFirst?.[3] ?? dayFirst[3], month, monthFirst?.[2] ?? dayFirst[1]);
}

function invoiceMoney(value) {
  const match = /^(?:([a-z]{3})\s*)?[$€£¥]?\s*(-?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?)(?:\s+([a-z]{3}))?$/iu.exec(value);
  if (!match) return null;
  const currencies = [match[1], match[3]].filter(Boolean).map(code => code.toUpperCase());
  if (currencies.some(code => !currencyCodes.has(code))) return null;
  const amount = match[2].replaceAll(",", "");
  const [whole, fraction = ""] = amount.replace("-", "").split(".");
  const minor = (Number(whole) * 100 + Number(fraction.padEnd(2, "0"))) * (amount.startsWith("-") ? -1 : 1);
  return Number.isSafeInteger(minor) && Math.abs(minor) <= maxInvoiceMinor ? { minor, currencies } : null;
}

const MAX_INVOICE_REVIEW_ITEMS = 100;

function invoiceReviewItems(lines) {
  const rows = [];
  for (const line of lines) {
    if (rows.length > MAX_INVOICE_REVIEW_ITEMS) break;
    if (line.length > 240 || INVOICE_TOTAL.test(line) || INVOICE_LINE_METADATA.test(line) ||
        /\b(?:description|qty)\s+(?:qty|quantity|unit price)\b/iu.test(line)) continue;
    const columns = line.split(/\s*\|\s*|\t+/u);
    if (columns.length === 4) {
      const [description, rawQuantity, rawPrice, rawTotal] = columns.map(value => value.trim());
      const quantity = Number(rawQuantity), price = invoiceMoney(rawPrice), total = invoiceMoney(rawTotal);
      if (price && total && /^\d+(?:\.\d{1,2})?$/u.test(rawQuantity) && quantity >= .01 && quantity <= 100_000 &&
          description.length >= 2 && description.length <= 180 && safeReviewText.test(description) &&
          Math.round(quantity * price.minor) === total.minor) {
        rows.push({ description, quantity, unitPrice: price.minor / 100, currencies: [...price.currencies, ...total.currencies] });
      }
      continue;
    }
    for (const separator of line.matchAll(/\s+/gu)) {
      const price = invoiceMoney(line.slice(separator.index + separator[0].length));
      if (!price) continue;
      const label = line.slice(0, separator.index).trim();
      const quantityLabel = /^(.*?)\s+[x×]\s*(\d+(?:\.\d{1,2})?)\s*@$/iu.exec(label);
      const description = (quantityLabel?.[1] || label).replace(/[:–—-]\s*$/u, "").trim();
      const quantity = quantityLabel ? Number(quantityLabel[2]) : 1;
      if (description.length >= 2 && description.length <= 180 && safeReviewText.test(description) &&
          /\p{L}/u.test(description) && !/\s\d+(\.\d+)?\s*$/u.test(description) &&
          quantity >= .01 && quantity <= 100_000) {
        rows.push({ description, quantity, unitPrice: price.minor / 100, currencies: price.currencies });
      }
      break;
    }
  }
  return rows;
}

/** Best-effort evidence for review. This does not create or issue an invoice. */
export function parseInvoiceReview(text = "", originalName = "") {
  const lines = String(text).slice(0, 20_000).split(/\r\n?|\n/u).map(line => line.trim()).filter(Boolean);
  const numbers = labeledInvoiceValues(lines, INVOICE_NUMBER);
  const number = oneInvoiceValue(numbers,
    value => /^[\p{L}\p{N}][\p{L}\p{N} ._/-]{0,79}$/u.test(value) ? value : null);
  const billTo = labeledInvoiceValues(lines, INVOICE_RECIPIENT);
  const issueDates = labeledInvoiceValues(lines, INVOICE_ISSUE_DATE);
  const dueDates = labeledInvoiceValues(lines, INVOICE_DUE_DATE);
  const totalValues = labeledInvoiceValues(lines, INVOICE_TOTAL);
  const heading = lines.slice(0, 12);
  const hasInvoiceEvidence = heading.some(line => INVOICE_HEADING.test(line)) ||
    (number && issueDates.length && (billTo.length || dueDates.length || totalValues.length));
  if (!hasInvoiceEvidence || (numbers.length > 1 && !number) ||
      heading.some(line => OTHER_FINANCIAL_HEADING.test(line))) return null;

  const rows = invoiceReviewItems(lines);
  const totalMinor = oneInvoiceValue(totalValues, value => invoiceMoney(value)?.minor);
  if (!rows.length && totalMinor === null) return null;
  const explicitCurrency = labeledInvoiceValues(lines, INVOICE_CURRENCY).map(value => value.toUpperCase());
  const allCurrency = new Set([...explicitCurrency, ...rows.flatMap(row => row.currencies),
    ...totalValues.flatMap(value => invoiceMoney(value)?.currencies || [])]);
  const currency = [...allCurrency][0];
  const clientName = oneInvoiceValue(billTo, value =>
    value.length <= 160 && safeReviewText.test(value) && /\p{L}/u.test(value) &&
    ![INVOICE_NUMBER, INVOICE_ISSUE_DATE, INVOICE_DUE_DATE, INVOICE_CURRENCY, INVOICE_TOTAL].some(label => label.test(value)) &&
    !/^(?:\d{4}-\d{2}-\d{2}|https?:\/\/)|(?:\p{Sc}|\b[A-Z]{3})\s*\d[\d,.]*\s*$/u.test(value) ? value : null);
  const taxRatePct = oneInvoiceValue(labeledInvoiceValues(lines, INVOICE_TAX), value => {
    const match = /^(\d{1,3}(?:\.\d{1,2})?)\s*%$/u.exec(value);
    return match && Number(match[1]) <= 100 ? Number(match[1]) : null;
  });
  const basename = String(originalName).split(/[/\\]/u).at(-1)?.trim();
  const fileName = basename && basename.length <= 180 && safeReviewText.test(basename) ? basename : "";
  const notes = [number ? "Original invoice number: " + number : "", fileName ? "Source file: " + fileName : ""].filter(Boolean).join("\n");
  return {
    clientName: clientName || "", issueDate: oneInvoiceValue(issueDates, invoiceDate) || "",
    dueDate: oneInvoiceValue(dueDates, invoiceDate) || "",
    currency: allCurrency.size === 1 && currencyCodes.has(currency) ? currency : "",
    lineItems: rows.slice(0, MAX_INVOICE_REVIEW_ITEMS)
      .map(({ description, quantity, unitPrice }) => ({ description, quantity, unitPrice })),
    ...(rows.length > MAX_INVOICE_REVIEW_ITEMS ? { itemLimitReached: true } : {}),
    taxRatePct: taxRatePct ?? "", notes,
    ...(fileName ? { fileName } : {}), ...(number ? { invoiceNumber: number } : {}),
    ...(totalMinor !== null ? { sourceTotalMinor: totalMinor } : {}),
  };
}

/* Best-effort text pull from a PDF: works for uncompressed text streams; many
   modern PDFs compress content, in which case we honestly report that. */
function pdfStrings(source) {
  return [...source.matchAll(/\(((?:\\.|[^()\\])*)\)/gu)]
    .map(match => match[1].replace(/\\([()\\])/gu, "$1")).filter(value => /[a-z0-9]/iu.test(value));
}

async function pdfText(file) {
  try {
    const buf = new Uint8Array(await readAsArrayBuffer(file));
    let ascii = "";
    for (let i = 0; i < buf.length; i++) { const c = buf[i]; ascii += c >= 32 && c < 127 ? String.fromCharCode(c) : c === 10 ? "\n" : " "; }
    const text = pdfStrings(ascii).join(" ").replace(/\s{2,}/gu, " ").trim();
    const invoiceText = [...ascii.matchAll(/\bBT\b([\s\S]*?)\bET\b/gu)]
      .flatMap(match => pdfStrings(match[1])).join("\n");
    return { text: text.length > 40 ? text : "", invoiceText };
  } catch { return { text: "", invoiceText: "" }; }
}

/* ---- top-level analyze --------------------------------------------------- */
export async function analyzeFile(file) {
  const kind = fileKind(file);
  const base = { name: file.name || "file", mime: file.type || "", size: file.size || 0, kind };

  if (kind === "image") {
    const dataUrl = await readAsDataUrl(file);
    let vis = null;
    try { vis = await analyzeImage(dataUrl); } catch { vis = null; }
    const findings = [];
    if (vis) {
      findings.push(`${vis.width}×${vis.height} (${vis.megapixels} MP), ${vis.orientation}, ${vis.brightness}`);
      if (vis.palette.length) findings.push(`Dominant tones: ${vis.palette.join(", ")}`);
      if (vis.docLike) findings.push("Looks like a document or receipt — I can pull text from it if you connect a vision model, or type the details and I'll build the invoice.");
    }
    const summary = vis
      ? `Photo · ${vis.width}×${vis.height}, ${vis.orientation}, ${vis.brightness}${vis.docLike ? " · looks like a document/receipt" : ""}.`
      : "Image attached.";
    return { ...base, dataUrl, vision: vis, findings, summary, invoiceDraft: null };
  }

  if (kind === "text" || kind === "pdf") {
    const pdf = kind === "pdf" ? await pdfText(file) : null;
    const text = pdf ? pdf.text : await readAsText(file);
    const parsed = text ? parseDocument(text) : null;
    const documentInvoiceReview = parseInvoiceReview(pdf ? pdf.invoiceText : text, file.name);
    const findings = [];
    let invoiceDraft = null;
    let summary = "";
    if (parsed && parsed.charCount) {
      if (parsed.vendor) findings.push(`From: ${parsed.vendor}`);
      if (parsed.dateText) findings.push(`Date: ${parsed.dateText}`);
      if (parsed.total) findings.push(`Total: ${parsed.currency} ${parsed.total.toFixed(2)}`);
      if (parsed.lineItems.length) findings.push(`${parsed.lineItems.length} line item${parsed.lineItems.length === 1 ? "" : "s"} detected`);
      summary = parsed.isInvoiceLike
        ? `Document · looks like a bill/receipt from ${parsed.vendor || "an unknown vendor"}, total ${parsed.currency} ${parsed.total.toFixed(2)}.`
        : `Document · ${parsed.lineCount} lines, ${parsed.charCount} characters. Ask me anything about it.`;
      if (parsed.isInvoiceLike && parsed.lineItems.length) {
        invoiceDraft = {
          clientName: parsed.vendor || "",
          lineItems: parsed.lineItems,
          taxRatePct: parsed.taxRatePct,
          notes: `Imported from ${file.name}`,
        };
      }
    } else if (kind === "pdf") {
      summary = "PDF attached — its text is compressed so I couldn't read it directly. Connect a vision model for full extraction, or tell me the details.";
      findings.push("Compressed PDF · text not directly readable");
    } else {
      summary = "Empty or unreadable document.";
    }
    return { ...base, text: text.slice(0, 20000), parsed, findings, summary, invoiceDraft, documentInvoiceReview };
  }

  // other file kinds — metadata only
  return {
    ...base,
    findings: [`${humanSize(file.size)} · ${file.type || "unknown type"}`],
    summary: `${file.name} attached (${humanSize(file.size)}). I can reference it, but I can only analyze images and text-based documents in depth.`,
    invoiceDraft: null,
  };
}
