import type { ChicagoShotsFollowUpCandidate } from "./chicagoshots-nexprospex-crm.js";

export type ChicagoShotsReplyDraft = {
  id: string;
  ref: string;
  contact_id: string;
  contact_name: string;
  organization: string;
  channel: "email" | "instagram" | "manual";
  destination_hint: string;
  subject: string;
  body: string;
  due_at: string;
  status: "approval_required";
  external_send: false;
};

function clean(value: unknown, max = 220) {
  return String(value ?? "").replace(/\s+/gu, " ").trim().slice(0, max);
}

function firstName(value: string) {
  return clean(value, 80).split(/\s+/u)[0] || "there";
}

export function buildChicagoShotsReplyDraft(candidate: ChicagoShotsFollowUpCandidate): ChicagoShotsReplyDraft {
  const channel = candidate.email ? "email" : candidate.instagram ? "instagram" : "manual";
  const destination = candidate.email || candidate.instagram || "Contact details need review";
  const subject = candidate.last_subject.toLowerCase().startsWith("re:")
    ? candidate.last_subject
    : `Re: ${candidate.last_subject || `ChicagoShots for ${candidate.organization}`}`;
  const body = `Hi ${firstName(candidate.name)},\n\nI wanted to follow up about ${candidate.organization}. Here are a couple examples of ChicagoShots sports media work: https://chicagoshots.com/sports/.\n\nWhat does your program need from outside sports media this season, if anything?\n\nJordan West\nChicagoShots`;
  return {
    id: `reply-${clean(candidate.task_id, 90)}`,
    ref: `nexprospex:${clean(candidate.task_id, 90)}`,
    contact_id: clean(candidate.contact_id, 100),
    contact_name: clean(candidate.name, 120),
    organization: clean(candidate.organization, 180),
    channel,
    destination_hint: clean(destination, 180),
    subject: clean(subject, 240),
    body,
    due_at: candidate.due_at,
    status: "approval_required",
    external_send: false,
  };
}

export function buildChicagoShotsReplyDrafts(candidates: ChicagoShotsFollowUpCandidate[], limit = 8) {
  const safeLimit = Math.max(1, Math.min(25, Math.floor(limit || 8)));
  const seen = new Set<string>();
  return candidates
    .filter((candidate) => candidate.task_id && !seen.has(candidate.task_id) && seen.add(candidate.task_id))
    .slice(0, safeLimit)
    .map(buildChicagoShotsReplyDraft);
}
