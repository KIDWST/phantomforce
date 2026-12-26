import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createChicagoShotsCampaign, recordChicagoShotsCampaignGmailSentEvidence, updateChicagoShotsCampaignContactOutcome, updateChicagoShotsCampaignContacts } from "../src/phantom-ai/chicagoshots-campaign-store.js";
import { chicagoShotsSentRecipientMatches } from "../src/phantom-ai/chicagoshots-gmail-evidence.js";

const root = await mkdtemp(join(tmpdir(), "chicagoshots-gmail-evidence-"));
const file = join(root, "campaigns.json");
let checks = 0;
try {
  const campaign = await createChicagoShotsCampaign({ name: "Spring Membership Discovery", template: "business_discovery",
    targetOutcome: "Learn which recurring member growth problem the buyer needs solved.", attributionTag: "spring-membership-discovery-test", actor: "owner", root: file });
  const prelinked = await createChicagoShotsCampaign({ name: "Pre-linked membership discovery", template: "business_discovery",
    targetOutcome: "Keep the saved buyer, tracking tag, and outreach plan connected from the first send.", attributionTag: "prelinked-membership-discovery-test",
    contactIds: ["contact-one", "contact-two"], actor: "owner", root: file });
  assert.deepEqual(prelinked.contactIds, ["contact-one", "contact-two"]); checks++;
  assert.deepEqual(prelinked.contactLinkHistory?.[0]?.toContactIds, ["contact-one", "contact-two"]); checks++;
  await assert.rejects(createChicagoShotsCampaign({ name: "Invalid production contacts", template: "custom",
    targetOutcome: "CRM contacts cannot be attached to a production-only campaign.", contactIds: ["contact-one"], actor: "owner", root: file }),
    (error: unknown) => (error as { statusCode?: number }).statusCode === 409); checks++;
  await updateChicagoShotsCampaignContacts({ campaignId: campaign.id, expectedContactIds: [], contactIds: ["contact-one", "contact-two"], actor: "owner", root: file });
  const first = await recordChicagoShotsCampaignGmailSentEvidence({ campaignId: campaign.id, contactId: "contact-one", connectionId: "gmail-connection-one", messageId: "gmail-message-one",
    subject: "ChicagoShots portfolio", sentAt: "2026-12-25T18:53:42.000Z", actor: "owner", root: file });
  assert.equal(first.state, "linked"); checks++;
  assert.equal(first.campaign.gmailSentEvidence?.[0]?.messageId, "gmail-message-one"); checks++;
  assert.equal(first.campaign.contactOutcomes?.find(row => row.contactId === "contact-one")?.source, "verified_gmail_message"); checks++;
  assert.equal(first.campaign.contactOutcomes?.find(row => row.contactId === "contact-one")?.status, "sent"); checks++;
  const retry = await recordChicagoShotsCampaignGmailSentEvidence({ campaignId: campaign.id, contactId: "contact-one", connectionId: "gmail-connection-one", messageId: "gmail-message-one",
    subject: "ChicagoShots portfolio", sentAt: "2026-12-25T18:53:42.000Z", actor: "owner", root: file });
  assert.equal(retry.state, "already_linked"); checks++;
  await assert.rejects(recordChicagoShotsCampaignGmailSentEvidence({ campaignId: campaign.id, contactId: "contact-two", connectionId: "gmail-connection-one", messageId: "gmail-message-one",
    subject: "ChicagoShots portfolio", sentAt: "2026-12-25T18:53:42.000Z", actor: "owner", root: file }), (error: unknown) => (error as { statusCode?: number }).statusCode === 409); checks++;
  await updateChicagoShotsCampaignContactOutcome({ campaignId: campaign.id, contactId: "contact-one", expectedStatus: "sent", status: "replied", actor: "owner", root: file });
  const later = await recordChicagoShotsCampaignGmailSentEvidence({ campaignId: campaign.id, contactId: "contact-one", connectionId: "gmail-connection-one", messageId: "gmail-message-two",
    subject: "Follow-up subject", sentAt: "2026-12-26T18:53:42.000Z", actor: "owner", root: file });
  assert.equal(later.campaign.contactOutcomes?.find(row => row.contactId === "contact-one")?.status, "replied"); checks++;
  assert.equal(later.campaign.gmailSentEvidence?.length, 2); checks++;
  const sameIdDifferentMailbox = await recordChicagoShotsCampaignGmailSentEvidence({ campaignId: campaign.id, contactId: "contact-two", connectionId: "gmail-connection-two", messageId: "gmail-message-one",
    subject: "Another mailbox message", sentAt: "2026-12-25T18:53:42.000Z", actor: "owner", root: file });
  assert.equal(sameIdDifferentMailbox.state, "linked"); checks++;
  assert.equal(sameIdDifferentMailbox.campaign.gmailSentEvidence?.length, 3); checks++;
  await assert.rejects(recordChicagoShotsCampaignGmailSentEvidence({ campaignId: campaign.id, contactId: "contact-two", connectionId: "gmail-connection-one", messageId: "gmail-message-three",
    subject: "Not a single recipient", sentAt: "not-a-date", actor: "owner", root: file }), (error: unknown) => (error as { statusCode?: number }).statusCode === 400); checks++;
  assert.equal(chicagoShotsSentRecipientMatches({ to: "Buyer <buyer@example.com>", cc: "", bcc: "" }, "buyer@example.com"), true); checks++;
  assert.equal(chicagoShotsSentRecipientMatches({ to: "buyer@example.com, other@example.com", cc: "", bcc: "" }, "buyer@example.com"), false); checks++;
  assert.equal(chicagoShotsSentRecipientMatches({ to: "buyer@example.com", cc: "other@example.com", bcc: "" }, "buyer@example.com"), false); checks++;
  assert.equal(chicagoShotsSentRecipientMatches({ to: "buyer@example.com", cc: "", bcc: "hidden@example.com" }, "buyer@example.com"), false); checks++;
  assert.equal(chicagoShotsSentRecipientMatches({ to: "buyer@example.com", cc: "", bcc: "" }, "bad-address"), false); checks++;
} finally {
  await rm(root, { recursive: true, force: true });
}
console.log(JSON.stringify({ ok: true, suite: "chicagoshots-campaign-gmail-evidence", checks }));
