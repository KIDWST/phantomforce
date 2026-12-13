const legacyPrefix = "Original invoice number: ";

export function normalizeInvoiceOriginalNumber(value) {
  if (typeof value !== "string") return "";
  const number = value.trim();
  return number.length <= 90 && !/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(number) ? number : "";
}

export function invoiceOriginalNumber(row) {
  if (row?.originalInvoiceNumber !== undefined) return normalizeInvoiceOriginalNumber(row.originalInvoiceNumber);
  if (row?.source !== "document_analysis" || typeof row.notes !== "string" || !row.notes.startsWith(legacyPrefix)) return "";
  const firstLine = row.notes.split(/\r\n?|\n/u, 1)[0];
  return normalizeInvoiceOriginalNumber(firstLine.slice(legacyPrefix.length));
}
