import type { OperationsInboxProjection } from "./operations-inbox.js";
import { CHICAGOSHOTS_TENANT_ID } from "./business-scope.js";
import { listChicagoShotsFeedback } from "./chicagoshots-feedback-store.js";

/** No sentiment filtering and no publication action. Permission evidence remains read-only source content. */
export async function projectChicagoShotsFeedbackForInbox(tenantId: string, file?: string): Promise<OperationsInboxProjection[]> {
  if (tenantId !== CHICAGOSHOTS_TENANT_ID) return [];
  return (await listChicagoShotsFeedback(2000, file)).map(feedback => ({
    sourceId: feedback.id, kind: "review", title: `Website feedback from ${feedback.name}`.slice(0, 300), author: feedback.name,
    body: ["PRIVATE WEBSITE FEEDBACK — visitor submitted; client identity is not verified.",
      ...(feedback.projectType ? [`Project: ${feedback.projectType}`] : []), "", feedback.message, "",
      feedback.quoteConsent.allowed ? "Quote permission: the visitor checked permission for a named website quote. Publication still requires review and approval."
        : "Quote permission: not granted. Keep this feedback private.",
      `Permission record: ${feedback.quoteConsent.policyVersion} · ${feedback.quoteConsent.recordedAt}`,
      "Website publication: not published."].join("\n"),
    occurredAt: feedback.createdAt, url: "https://chicagoshots.com/reviews/",
  }));
}
