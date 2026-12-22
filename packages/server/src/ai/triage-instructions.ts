/**
 * Append the active country plugin's document-classification vocabulary to the
 * base triage prompt, so the model distinguishes local order-confirmation /
 * proforma titles from a real invoice at generation time. Jurisdiction-specific
 * wording lives in the plugin, not here. Empty/blank hints leave the base
 * prompt unchanged.
 */
export function withDocumentHints(
  baseInstructions: string,
  hints: string,
): string {
  if (hints.trim().length === 0) return baseInstructions;
  return `${baseInstructions}\n\n${hints}`;
}

/** The organization's own identity. Stable across documents, so it belongs in
 *  the shared, cache-stable session system prompt (ADR-0046). */
export interface OrgIdentity {
  name: string | null;
  vatNumber: string | null;
  iban: string | null;
}

/** The organization identity line of the shared session system prompt. */
export function orgIdentityLine(org: OrgIdentity): string {
  return `YOUR ORGANIZATION: name="${org.name ?? 'unknown'}", VAT="${org.vatNumber ?? 'unknown'}", IBAN="${org.iban ?? 'unknown'}".`;
}

/**
 * The per-document direction guidance. The direction was determined
 * deterministically by matching the org IBAN against the document, so the LLM
 * should trust it rather than re-derive it. It changes from document to
 * document, so it goes into a step turn AFTER the document, never into the
 * shared system prompt (that would break prefix caching).
 *
 * When direction is "outgoing": the agent should use kind="new_sales_invoice",
 * extract the CUSTOMER (buyer) into `customer_proposal`, and fill
 * `outgoing_signals` truthfully.
 *
 * When direction is "incoming": kind="new_expense" with a `supplier_proposal`.
 */
export function directionGuidance(direction: 'incoming' | 'outgoing'): string {
  return (
    `This document has been pre-classified as direction="${direction}" (decided by matching your IBAN against the document — trust it).` +
    `\nReport \`document_type\` accurately (invoice | receipt | bank_statement | credit_note | order_confirmation | proforma | other).` +
    `\nWhen direction is "outgoing", set kind="new_sales_invoice", extract the CUSTOMER (buyer) into \`customer_proposal\` and the document's OWN invoice number (the schema field is named \`supplier_invoice_number\` for legacy reasons — for an outgoing invoice this is YOUR invoice number) into \`supplier_invoice_number\`, and set the \`outgoing_signals\` booleans truthfully (does YOUR org name / VAT appear as the issuer/seller? is there a distinct buyer block? does the document call itself an invoice?).` +
    `\nWhen direction is "incoming", behave as before: kind="new_expense" with a \`supplier_proposal\`.`
  );
}
