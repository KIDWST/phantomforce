const EMAIL = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/iu;
const EMAILS = /[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+/giu;

export function chicagoShotsSentRecipientMatches(headers: unknown, contactEmail: unknown) {
  if (!headers || typeof headers !== "object" || typeof contactEmail !== "string") return false;
  const fields = headers as Record<string, unknown>;
  const expected = contactEmail.trim().toLowerCase();
  if (!EMAIL.test(expected)) return false;
  const recipients = (value: unknown) => typeof value === "string" ? [...value.matchAll(EMAILS)].map((match) => match[0].toLowerCase()) : [];
  const to = recipients(fields.to), cc = recipients(fields.cc), bcc = recipients(fields.bcc);
  return to.length === 1 && to[0] === expected && cc.length === 0 && bcc.length === 0;
}
