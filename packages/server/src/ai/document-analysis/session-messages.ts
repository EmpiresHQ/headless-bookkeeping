import { MAX_ISSUES, MAX_LINES } from './analysis-output';

/**
 * Messages of the vision document-analysis session (ADR-0046), laid out for
 * prefix caching: everything that is the same for every step comes first and
 * never changes inside a session.
 *
 *   system     analysisSystemPrompt()     same bytes for every document of
 *                                         the installation
 *   user       documentMessage()          the document, sent once: page
 *                                         images, or a born-digital PDF's text
 *   user       step 1 — triage            ┐ each step is appended after the
 *   assistant  step 1 answer              │ previous step's answer, so a
 *   user       step 2 — extraction        │ request is the previous request
 *   assistant  step 2 answer              │ plus a suffix and the server can
 *   user       step 3 — classification    ┘ reuse the encoded document
 *
 * Every step restates what its fields mean: llama.cpp turns the JSON schema
 * into a grammar only, the model never reads the schema's descriptions.
 */

export interface AnalysisPage {
  /** Image bytes (PNG or JPEG). */
  buffer: Buffer;
  mimeType: 'image/png' | 'image/jpeg';
}

/**
 * What the session reads. A born-digital PDF's own text is exact and costs a
 * fraction of the images; everything else (photos, scans, scans with a
 * scanner's OCR layer) is read from the page images.
 */
export type AnalysisInput =
  | { kind: 'images'; pages: AnalysisPage[] }
  | { kind: 'text'; text: string; pageCount: number };

export type SessionContentPart =
  | { type: 'text'; text: string }
  | { type: 'image'; image: string; mimeType: string };

export type SessionMessage =
  | { role: 'user'; content: string | SessionContentPart[] }
  | { role: 'assistant'; content: string };

export interface AnalysisOrgIdentity {
  name: string | null;
  vatNumber: string | null;
  registrationNumber: string | null;
  iban: string | null;
}

/**
 * The session's system prompt: the operator's instruction plus the identity of
 * the organization whose books these are. Stable for every document and step.
 * The category list is here too: it is the same for every document, so it is
 * computed once and then reused from the prefix cache. Step rules and lookup
 * data belong to the step that uses them.
 */
export function analysisSystemPrompt(
  instruction: string,
  org: AnalysisOrgIdentity,
  categories: { key: string; label: string }[] = [],
): string {
  return (
    instruction +
    '\n\nOUR ORGANIZATION (the books being kept): ' +
    `name="${org.name ?? 'unknown'}", VAT="${org.vatNumber ?? 'unknown'}", ` +
    `registry number="${org.registrationNumber ?? 'unknown'}", IBAN="${org.iban ?? 'unknown'}".` +
    '\n\nAnswer every step with compact JSON on one line: no indentation, no line breaks.' +
    (categories.length
      ? '\n\nCATEGORIES (expense categories, key: label): ' +
        categories.map((c) => `${c.key}: ${c.label}`).join('; ') +
        '.'
      : '')
  );
}

/** The document, sent once at the start of the session. */
export function documentMessage(input: AnalysisInput): SessionMessage {
  if (input.kind === 'text') {
    return {
      role: 'user',
      content:
        `The document: the text layer of a ${input.pageCount}-page PDF, ` +
        "exactly as the issuer's software wrote it. Pages are separated by " +
        'a line with ---.\n\n' +
        input.text,
    };
  }
  return pagesMessage(input.pages);
}

/** The page images, in order, as one user message. */
/** The page images, in order, as one user message. */
export function pagesMessage(pages: AnalysisPage[]): SessionMessage {
  return {
    role: 'user',
    content: [
      {
        type: 'text',
        text: `The document: ${pages.length} page image(s), in page order.`,
      },
      ...pages.map(
        (page): SessionContentPart => ({
          type: 'image',
          image: page.buffer.toString('base64'),
          mimeType: page.mimeType,
        }),
      ),
    ],
  };
}

export const TRIAGE_STEP =
  'STEP: triage. Decide what this file is before anything is extracted.\n' +
  'document_class:\n' +
  '- invoice: a bill for goods or services, including a final invoice that is already paid.\n' +
  '- receipt: proof of a purchase paid at the time (till receipt, card slip, online order receipt).\n' +
  '- credit_note: a document that reduces or cancels an earlier invoice.\n' +
  '- proforma, order, quote, delivery_note: preliminary or accompanying documents with no final payment obligation yet.\n' +
  '- bank_statement: an account statement listing bank transactions.\n' +
  '- contract: an agreement, terms or conditions.\n' +
  '- bundle: several independent business documents in one file. Attachments to one invoice (its terms, its delivery note) are NOT a bundle.\n' +
  '- not_business: no accounting content at all: marketing, newsletters, privacy policies, personal mail, travel itineraries.\n' +
  '- unreadable: the pages cannot be read.\n' +
  'A title alone does not decide the class: a document titled "Tellimus"/order that has a seller, a buyer, a number, a date, items, final totals and payment details is an invoice.\n' +
  'concerns_us: yes when our organization is printed as seller or buyer; no only when the document is clearly between other parties; unclear when no buyer is printed (a till receipt) or you cannot tell.\n' +
  'reason: one sentence naming what you saw.';

export const EXTRACTION_STEP =
  'STEP: extraction. Read what the document states and copy values as printed. ' +
  "Always write document_number, issue_date, tax_point_date, currency, vat_marking, totals.gross, totals.vat, and each line's net and gross: the printed value, or null when it is not printed. " +
  'Every other field: write it only when the document prints it, otherwise leave it out (no null).\n' +
  '- document_type: as in the triage step. document_number: the number of THIS document (labelled e.g. No, Nr, #, Arve, Fat., Invoice), never an order or customer number.\n' +
  '- issue_date, tax_point_date (date of supply, if printed separately), due_date: YYYY-MM-DD.\n' +
  '- currency: ISO 4217 code, only if printed or shown by a symbol.\n' +
  '- order_reference: an order number the document refers to. original_invoice_number: for a credit note, the invoice it corrects.\n' +
  '- vat_marking: a VAT note exactly as printed (e.g. "Reverse charge", "VAT exempt under Article 132", "Käibemaksuta").\n' +
  '- seller and buyer: name, registration_number (company registry number), vat_number (with its country prefix), country (ISO code from the address or the VAT prefix), address, iban, email, phone. The seller issued the document; the buyer is billed by it. Write {} for a party that is not printed.\n' +
  `- lines: every item line in printed order, at most ${MAX_LINES}: description, page, net and gross (each null when the line does not print it), and the printed ones of quantity, unit, unit_price, discount, vat_rate_percent (22 for 22%), vat. A shipping, fee or discount line is a line. A payment or prepayment row is NOT a line.\n` +
  '- totals: net, vat, gross = the invoiced total after discounts and BEFORE payments or prepayments; prepaid = payments or advances already applied; amount_due = what remains to pay; vat_breakdown: one row per VAT rate printed.\n' +
  '- payment: iban and reference to pay to; status paid when the document says it is paid or shows a zero amount due after a payment, unpaid when an amount is due, unknown otherwise.\n' +
  '- Amounts are integer minor units: "1 234,50" → 123450, "16.00" → 1600. Never divide by 100 and never compute a value the document does not print.\n' +
  `- issues: up to ${MAX_ISSUES} problems you SEE, not fields that are simply absent: contradictory (printed values disagree, e.g. lines do not add up to the total, or two totals in different currencies), unreadable (printed but cannot be read), ambiguous (printed but could mean two things). field names the field, e.g. "totals.gross". Leave issues out when there are none.`;

/** Pass-through of the data the classification step is given. */
export interface ClassificationStepInput {
  /** What the application decided the document is for the books. */
  kind: 'new_expense' | 'new_sales_invoice' | 'correction' | 'not_a_document';
  direction: 'incoming' | 'outgoing';
  /** The existing supplier the lookup matched, if any. */
  supplier: { name: string; country: string } | null;
  /** Categories earlier documents of this supplier were booked to. */
  pastCategories: { category: string; count: number }[];
}

/**
 * Step 3. The application has already decided the kind, direction, amounts
 * and counterparty from steps 1–2 and its lookup; the model only judges the
 * categories and the EU place-of-supply facts. The category list is in the
 * system prompt, so it is cached across documents.
 */
export function classificationStep(input: ClassificationStepInput): string {
  return (
    'STEP: classification. The application has decided from your answers: ' +
    JSON.stringify({
      kind: input.kind,
      direction: input.direction,
      matched_supplier: input.supplier,
      past_categories_of_this_supplier: input.pastCategories,
    }) +
    '\nJudge only the following, from the document and the facts you extracted:\n' +
    '- category: the expense category of the whole purchase, from CATEGORIES; null unless kind is new_expense. ' +
    'Past categories are advisory: classify what was actually bought.\n' +
    '- line_categories: one entry per extracted line, in the same order: line_index (0-based), category from CATEGORIES, ' +
    'confidence 0–1, one-sentence explanation. Lines of one document may differ. Empty unless kind is new_expense.\n' +
    '- confidence: 0–1, how sure you are of the category.\n' +
    '- service_place_rule, place_of_supply_country, eu_vat_facts: only from explicit document evidence ' +
    '(ticketed journey countries, property/event/handover country, hire duration, physical/virtual attendance, onboard details), ' +
    'referencing each fact; otherwise null. Never infer passenger carriage from an airline name or general B2B from a foreign address.'
  );
}

/** The assistant turn that records a step's answer in the conversation. */
export function assistantTurn(answer: {
  text?: string;
  object?: unknown;
}): SessionMessage {
  return {
    role: 'assistant',
    content:
      answer.text && answer.text.trim().length > 0
        ? answer.text
        : JSON.stringify(answer.object ?? null),
  };
}

/** Shown after a rejected answer, so the retry is not the same request. */
export function rejectionMessage(reason: string): string {
  return (
    `That answer was rejected: ${reason}\n` +
    'Reply again with the complete corrected JSON answer. Leave out an ' +
    'optional object you cannot fill correctly instead of putting null in a ' +
    'required field.'
  );
}
