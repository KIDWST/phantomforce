const subject = 'Your ChicagoShots project request';
const maxMailtoLength = 1800;
const dateLabel = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' });
const singleAddress = /^[a-z0-9_'%+-]+(?:\.[a-z0-9_'%+-]+)*@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/iu;

function replyRecipient(value) {
  if (typeof value !== 'string' || !/^[\x20-\x7e]+$/u.test(value)) return '';
  const address = value.trim();
  return address.length <= 254 && address.indexOf('@') <= 64 && singleAddress.test(address) ? address : '';
}

function originalAnswer(fields, answers, role) {
  const matching = fields.filter(field => field?.role === role);
  const field = matching.length === 1 ? matching[0] : null;
  if (field?.visible !== true || typeof field.id !== 'string' || !Object.hasOwn(answers, field.id)) return undefined;
  if (role === 'email' && (field.type !== 'email' || fields.filter(item => item?.id === field.id).length !== 1)) return undefined;
  return answers[field.id];
}

function requestedDateLabel(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(value) || value.startsWith('0000')) return '';
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === value ? dateLabel.format(date) : '';
}

function hasAnswer(value) {
  return typeof value === 'string' ? Boolean(value.trim())
    : Array.isArray(value) && value.some(item => typeof item === 'string' && item.trim());
}

export function projectRequestReplyDraft(detail) {
  const fields = detail?.formSnapshot?.fields;
  const answers = detail?.answers;
  if (!Array.isArray(fields) || !answers || typeof answers !== 'object' || Array.isArray(answers)) return null;
  const readAnswer = role => originalAnswer(fields, answers, role);
  const to = replyRecipient(readAnswer('email'));
  if (!to) return null;

  const rawName = readAnswer('name');
  const name = typeof rawName === 'string' ? rawName.trim() : '';
  const greeting = /^[\p{L}\p{M}][\p{L}\p{M}\p{N} .’'&-]{0,79}$/u.test(name) ? 'Hi ' + name + ',' : 'Hi,';
  const start = readAnswer('dateStart');
  const end = readAnswer('dateEnd');
  const startLabel = requestedDateLabel(start);
  const endLabel = requestedDateLabel(end);
  const dateNote = !startLabel ? '' : endLabel && end > start
    ? 'You listed ' + startLabel + ' to ' + endLabel + ' as your requested dates.'
    : 'You listed ' + startLabel + ' as your requested date.';

  const questions = [];
  if (!startLabel) questions.push('Could you share your preferred date or date range?');
  if (!hasAnswer(readAnswer('location'))) questions.push('What venue or city should we plan around?');
  if (!hasAnswer(readAnswer('deliverables')) && !hasAnswer(readAnswer('brief'))) {
    questions.push('What would you like photographed or filmed?');
  }

  const body = [
    greeting,
    'Thank you for reaching out to ChicagoShots. We received your project request and are reviewing the details.',
    dateNote,
    questions.join(' '),
    'ChicagoShots',
  ].filter(Boolean).join('\r\n\r\n');
  return { to, subject, body };
}

export function projectRequestReplyMailto(draft, body = draft?.body) {
  const to = replyRecipient(draft?.to);
  const subject = draft?.subject;
  if (!to || typeof subject !== 'string' || !subject.trim() || subject.length > 160 ||
      /[<>\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069]/u.test(subject) ||
      typeof body !== 'string' || body.length > maxMailtoLength || !body.trim() || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/u.test(body)) return '';
  const address = encodeURIComponent(to).replace('%40', '@');
  const query = new URLSearchParams({ subject, body: body.replace(/\r\n|\r|\n/gu, '\r\n') }).toString().replaceAll('+', '%20');
  const link = 'mailto:' + address + '?' + query;
  return link.length <= maxMailtoLength ? link : '';
}
