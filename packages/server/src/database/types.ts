import type { Generated } from 'kysely';

export interface Database {
  organization: OrganizationTable;
  account: AccountTable;
  voucher: VoucherTable;
  voucher_line: VoucherLineTable;
  fx_reference_rate: FxReferenceRateTable;
  fx_rate_probe: FxRateProbeTable;
  voucher_sequence: VoucherSequenceTable;
  expense: ExpenseTable;
  expense_create_operation: ExpenseCreateOperationTable;
  sales_invoice: SalesInvoiceTable;
  sales_invoice_presentation_revision: SalesInvoicePresentationRevisionTable;
  sales_invoice_send_event: SalesInvoiceSendEventTable;
  override: OverrideTable;
  policy_config: PolicyConfigTable;
  reporting_period: ReportingPeriodTable;
  document: DocumentTable;
  document_source: DocumentSourceTable;
  entity: EntityTable;
  entity_identifier: EntityIdentifierTable;
  bank_statement: BankStatementTable;
  bank_transaction: BankTransactionTable;
  bank_settlement_usage: BankSettlementUsageTable;
  bank_transaction_source: BankTransactionSourceTable;
  bank_import_conflict: BankImportConflictTable;
  bank_duplicate_repair: BankDuplicateRepairTable;
  bank_transaction_alias: BankTransactionAliasTable;
  bank_import_job: BankImportJobTable;
  bank_mapping_profile: BankMappingProfileTable;
  reconciliation_match: ReconciliationMatchTable;
  approval: ApprovalTable;
  audit_finding: AuditFindingTable;
  vat_report: VatReportTable;
  conversation: ConversationTable;
  message: MessageTable;
  artifact: ArtifactTable;
  conversation_document: ConversationDocumentTable;
  conversation_business_object: ConversationBusinessObjectTable;
  api_token: ApiTokenTable;
  ai_proposal: AiProposalTable;
  setting: SettingTable;
  audit_log: AuditLogTable;
  credit_note: CreditNoteTable;
  fixed_asset: FixedAssetTable;
  fixed_asset_depreciation: FixedAssetDepreciationTable;
  statutory_submission_event: StatutorySubmissionEventTable;
  statutory_filing_snapshot: StatutoryFilingSnapshotTable;
  mailbox_connector: MailboxConnectorTable;
  business_trip: BusinessTripTable;
  allowance: AllowanceTable;
  prepayment_advance: PrepaymentAdvanceTable;
  prepayment_allocation: PrepaymentAllocationTable;
  prepayment_refund: PrepaymentRefundTable;
}

export interface OrganizationTable {
  id: Generated<number>;
  country: string;
  // Nullable override: NULL means "inherit base currency from the country
  // plugin" (ADR-0004).
  base_currency: string | null;
  vat_registered: number;
  // Which kind of VAT registration (issue #211): 'ordinary' (maksukohustuslane,
  // deducts input VAT) | 'limited' (piiratud maksukohustuslane — self-assesses
  // the output tax on specified acquisitions, deducts nothing).
  vat_registration_kind: Generated<string>;
  // Right to deduct input VAT: 'full' | 'partial' | 'none' (issue #211).
  input_vat_entitlement: Generated<string>;
  // The deductible proportion in PER MILLE (0…1000) when the entitlement is
  // 'partial'; NULL otherwise, enforced by a CHECK.
  input_vat_deduction_permille: number | null;
  // Legal form: 'company' | 'sole_proprietor' (ADR-0017/ADR-0023).
  // Generated because migration 017 adds DEFAULT 'company'.
  org_type: Generated<string>;
  created_at: number;
  // Declarant identity for statutory reports (migration 037).
  vat_registration_number: string | null;
  registry_code: string | null;
  // Own IBAN printed on outgoing invoices — signals document direction (migration 046).
  iban: string | null;
  name: string | null;
}

export interface AccountTable {
  id: Generated<number>;
  code: string;
  name: string;
  // enum: 'asset' | 'liability' | 'equity' | 'revenue' | 'expense'
  type: string;
  // Nullable: set only for foreign-currency accounts (e.g. BANK_USD).
  currency: string | null;
  // Self-referential FK for chart hierarchy; traversal is deferred (Wave 2
  // reserves the column only).
  parent_id: number | null;
  // SQLite boolean (0/1): 1 = system-managed, 0 = user-managed.
  is_system: number;
}

export interface VoucherTable {
  id: Generated<number>;
  voucher_number: string;
  // ISO date string; drives Reporting-period membership (CONTEXT: tax-point).
  tax_point_date: string;
  // Unix seconds, set when the voucher is posted; null while unposted.
  posted_at: number | null;
  // Reserved for the hash chain (ADR-0013). Wave 2 never writes it.
  previous_hash: string | null;
  // FK to another voucher; set by the reversal flow (Task 18), null here.
  reverses_id: number | null;
  corrects_object_type: string | null;
  corrects_object_id: number | null;
  reason: string | null;
  /**
   * The financial year (a `reporting_period` row with `kind = 'annual'`) whose
   * CLOSE posted this voucher — the trusted mark of a year-end adjustment
   * (issue #207). Written only by the validated annual-close posting path, never
   * from a request payload, and immutable once the voucher is posted (ADR-0019
   * trigger). A VAT snapshot excludes the vouchers carrying it, so a year-end
   * adjustment booked after the month was filed never drifts a frozen return.
   */
  annual_close_period_id: number | null;
  /**
   * The input-VAT deduction entitlement this purchase was POSTED at (issue
   * #211): why it applied (`input_vat_entitlement_basis`) and the exact integer
   * fraction of the tax that was deducted. Frozen here because the
   * organisation's settings move and a posted voucher must keep saying what it
   * was booked on. NULL = no input-VAT decision was recorded on this voucher
   * (a sale, a system entry, or anything posted before this column existed).
   */
  vat_decision: string | null;
  input_vat_entitlement_basis: string | null;
  input_vat_deduction_numerator: number | null;
  input_vat_deduction_denominator: number | null;
}

export interface VoucherLineTable {
  id: Generated<number>;
  voucher_id: number;
  account_id: number;
  // Cents in the original currency.
  amount: number;
  currency: string;
  // Cents in base currency (EUR).
  base_amount: number;
  fx_rate: number;
  // Provenance of `fx_rate` (issue #203). NULL on lines posted before the
  // provenance columns existed — such a line stays distinguishable as
  // "rate source unknown" rather than being retroactively blessed.
  // The publication date the rate was taken from (YYYY-MM-DD). Differs from
  // the voucher's tax point whenever the authority published nothing that day.
  fx_rate_date: string | null;
  // The publishing authority ('ECB'), or 'identity' / 'bank_statement'.
  fx_rate_source: string | null;
  vat_code: string | null;
  // SQLite boolean (0/1): 1 = debit, 0 = credit.
  is_debit: number;
}

export interface SalesInvoiceTable {
  id: Generated<number>;
  customer_id: number | null;
  invoice_number: string;
  gross_amount: number;
  vat_amount: number;
  currency: string;
  tax_point_date: string;
  due_date: string | null;
  status: string;
  sent_at: number | null;
  voucher_id: number | null;
  // Raw VAT code/rate as printed on the counterparty's source document
  // (opaque evidence, never used for booking — ADR-0002).
  document_vat_marking: string | null;
  // FK to the intake document that originated this invoice — null for manually created invoices.
  document_id: number | null;
  // What THIS invoice supplies: 'goods' | 'services'. Null ⇒ fall back to the
  // customer entity's goods_vs_services (pre-#209 behavior, preserved).
  supply_type: string | null;
  // Place-of-supply rule for a service supply (KMS §10). 'general' is the
  // residual rule and the default; any other value names a declared exception
  // the plugin refuses to auto-classify. Generated: migration 076 gives the
  // column DEFAULT 'general', so an insert may omit it.
  service_place_rule: Generated<string>;
  // The rendition the customer currently receives (migration 091, issue #429).
  // NULL for an invoice with no document at all. `document_id` above remains
  // the immutable ORIGINAL source.
  current_presentation_revision_id: number | null;
  created_at: number;
  updated_at: number;
}

/**
 * One append-only sales-invoice presentation revision (issue #429). The first
 * row is the original source document; later rows select or upload a revised
 * customer-facing PDF. No voucher, VAT, period or status is represented here:
 * a presentation revision is metadata about the document, not an accounting
 * event.
 */
export interface SalesInvoicePresentationRevisionTable {
  id: Generated<number>;
  sales_invoice_id: number;
  revision_number: number;
  document_id: number;
  // SHA-256 of the document at revision time.
  document_hash: string;
  previous_revision_id: number | null;
  // 'original' | 'selected' | 'uploaded'
  source: string;
  actor: string;
  reason: string;
  // NULL for the original row; unique per invoice otherwise.
  idempotency_key: string | null;
  request_fingerprint: string | null;
  created_at: number;
}

/**
 * A send attempt recorded by POST /api/sales-invoices/:id/send (marks sent
 * only; no mail is sent). `presentation_revision_id` is NULL when the version
 * sent is unknown — historical sends are NOT retroactively assigned a version.
 */
export interface SalesInvoiceSendEventTable {
  id: Generated<number>;
  sales_invoice_id: number;
  presentation_revision_id: number | null;
  sent_at: number;
  actor: string;
  created_at: number;
}

export interface ExpenseTable {
  id: Generated<number>;
  document_id: number | null;
  supplier_id: number | null;
  category: string;
  gross_amount: number;
  vat_amount: number;
  currency: string;
  tax_point_date: string;
  // enum: 'draft' | 'pending' | 'posted' | 'reversed'
  status: string;
  voucher_id: number | null;
  // Raw VAT code/rate as printed on the counterparty's source document
  // (opaque evidence, never used for booking — ADR-0002).
  document_vat_marking: string | null;
  supplier_invoice_number: string | null;
  // Fixed-asset intake (migration 047): set only when the expense was
  // categorized as a fixed asset; NULL otherwise. The name + optional
  // useful-life / residual overrides feed the register row created at post time.
  asset_name: string | null;
  asset_useful_life_years: number | null;
  asset_residual_value_minor: number | null;
  // Set when the Expense was paid by a Claimant out of pocket (migration 056).
  // null = normal AP expense; set → CLAIMANT_PAYABLE credit leg.
  claimant_id: number | null;
  // The place-of-supply facts (migration 085, issue #403):
  // WHICH rule governs the purchase's services (NULL ≡ 'general', the
  // residual rule, or a declared local-consumption exception such as
  // 'immovable_property' / 'restaurant_catering')…
  service_place_rule: string | null;
  // …and WHERE the rule's location physically is (the ISO country the supply
  // was performed in / the property stands). A declared exception without a
  // recorded country is an incomplete declaration — held, never guessed.
  place_of_supply_country: string | null;
  eu_vat_facts: string | null;
  // Whether the receipt is addressed to the Organisation (migration 056).
  // true → normal VAT reclaim; false | null → NULL_VAT_CODE (conservative).
  // Stored as INTEGER (0/1/null) per SQLite boolean convention.
  company_addressed_receipt: number | null;
  // LLM classification facts preserved from triage (migration 060, ADR-0039).
  // Stored so Details can render them without re-invoking the model.
  ai_confidence: number | null;
  ai_document_type: string | null;
  ai_kind: string | null;
  created_at: number;
  updated_at: number;
}

export interface OverrideTable {
  id: Generated<number>;
  business_object_type: string;
  business_object_id: number;
  rule_type: string;
  rule_name: string;
  reason: string;
  created_by: string;
  created_at: number;
}

export interface PolicyConfigTable {
  id: Generated<number>;
  key: string;
  value: string;
  updated_at: number;
}

export interface ReportingPeriodTable {
  id: Generated<number>;
  name: string;
  start_date: string;
  end_date: string;
  /**
   * Which timeline this period belongs to (issue #207): `vat` — the tax
   * calendar a KMD is filed for — or `annual` — an independent financial year
   * the annual accounts are produced and closed for. The two coexist over the
   * same dates; the overlap guard applies WITHIN a timeline.
   */
  kind: Generated<string>;
  status: string;
  filed_at: number | null;
  vat_report_snapshot_id: number | null;
  created_at: number;
}

export interface DocumentTable {
  id: Generated<number>;
  hash: string;
  filename: string;
  mime_type: string;
  size_bytes: number;
  storage_path: string | null;
  // enum: 'pending' | 'triaged' | 'needs_triage' | 'processed' | 'error'
  // (CHECK widened in migration 030; owned by IntakeWorkflowService, ADR-0024)
  status: string;
  // Nullable JSON (TEXT): the JSON-stringified TriageResult that blocked this
  // document on the supplier-unresolved route (migration 039). NULL otherwise.
  // Read-only successful extraction, independent of supplier replay eligibility.
  classification_snapshot: Generated<string | null>;
  pending_triage_result: string | null;
  // Nullable JSON (TEXT): deterministic Pass-2 enrichment retained alongside
  // pending_triage_result for parked replay/debug flows.
  pending_triage_enrichment: string | null;
  // Unix seconds — set when intake workflow starts processing; cleared on
  // completion. NULL = idle (not currently in the intake pipeline).
  processing_since: Generated<number | null>;
  // Number of times the intake worker has claimed this document for
  // processing (migration 053). The claim query excludes documents at the
  // attempt cap so a repeatedly-failing document cannot block the queue.
  processing_attempts: Generated<number>;
  // Nullable FK → entity(id). Set at upload time when the sender is a known
  // Claimant (role: employee | director). The IntakeQueueWorker reads this
  // and passes it to IntakeWorkflowService so channel context is not lost.
  claimant_id: number | null;
  // Relative path to the rendered thumbnail (migration 060).
  // NULL = not yet rendered; triggers lazy fallback in the triage UI.
  preview_path: string | null;
  created_at: number;
}

export interface DocumentSourceTable {
  id: Generated<number>;
  document_id: number;
  channel: string;
  source_identifier: string | null;
  received_at: number;
  // Unix seconds the asset was captured on-device (iOS). NULL for non-mobile channels.
  captured_at: number | null;
  // Raw JSON string of the on-device pre-check result (scores + decision). NULL otherwise.
  precheck_json: string | null;
}

export interface VoucherSequenceTable {
  year: string;
  last_number: number;
}

// Entity: a counterparty (supplier or customer) identified by strong keys,
// never by raw name (ADR-0014). Stores ONLY intrinsic facts — no VAT code.
export interface EntityTable {
  id: Generated<number>;
  // 'supplier' | 'customer'
  role: string;
  // ISO 3166-1 alpha-2 country code
  country: string;
  name: string;
  // 'goods' | 'services' | 'unknown'
  goods_vs_services: string | null;
  // Whether this counterparty is a taxable person acting as such:
  // 'taxable_business' | 'non_taxable' | 'unknown'. NULL ⇒ never recorded,
  // read as unknown — never as a consumer (issue #209).
  tax_status: string | null;
  created_at: number | null;
  updated_at: number | null;
}

// Identifiers anchored on a strong registration key (CVR/VAT number), IBAN,
// merchant descriptor, name alias, email, phone, or address. The kind column
// is free-form text validated by a CHECK constraint in the migration.
export interface EntityIdentifierTable {
  id: Generated<number>;
  entity_id: number;
  // 'registration_key' | 'iban' | 'merchant_descriptor' | 'name_alias' | 'email' | 'phone' | 'address'
  kind: string;
  value: string;
  // SQLite boolean (0/1): 1 = confirmed by user, 0 = unconfirmed (e.g. raw
  // merchant_descriptor before user teaches it).
  confirmed: number;
}

// Bank statement: an uploaded statement file for a specific bank account,
// covering a date range.
export interface BankStatementTable {
  id: Generated<number>;
  account_id: number;
  start_date: string;
  end_date: string;
  uploaded_at: number;
  file_path: string | null;
  // The source-replay identity (issue #399): hash of the normalized, sorted
  // row multiset + the import's identity inputs. UNIQUE where not NULL.
  content_hash: string | null;
  // The bank, as asserted by this import (issue #399). NULL = unknown —
  // an unknown provider never merges across statements.
  provider_code: string | null;
  // The bank's own account reference the statement covers (IBAN/account
  // number). NULL = unknown — identity is incomplete and never merges.
  source_account_ref: string | null;
}

// BankImportJob: tracks an async bank-statement import job (UI polls status).
// States: 'running' → 'done' | 'failed'.
export interface BankImportJobTable {
  id: Generated<number>;
  // 'running' | 'done' | 'failed'
  status: string;
  account_code: string;
  statement_id: number | null;
  error: string | null;
  // JSON import summary (issue #399): new/known/conflict counts + conflicts.
  summary: string | null;
  created_at: number;
  updated_at: number;
}

// BankMappingProfile: a successful column mapping for one bank account and
// export format, reusable on repeat imports without an LLM call.
export interface BankMappingProfileTable {
  id: Generated<number>;
  account_code: string;
  // SHA-256 over the ordered, trimmed header names (see headerSignature).
  header_hash: string;
  // The header names as JSON, for humans/debugging.
  header_json: string;
  // The validated applyRules ruleset as JSON.
  ruleset_json: string;
  // The import job that produced the profile; NULL for an operator seed.
  source_job_id: number | null;
  created_at: number;
  last_used_at: number;
}

// Bank transaction: a single line from a bank statement. Amount is signed
// cents: positive = incoming/credit, negative = outgoing/debit.
/** Issue #403: which expense a bank settlement line evidences (atomic claim). */
export interface BankSettlementUsageTable {
  bank_transaction_id: number;
  expense_id: number;
  // 'auto' (a draft generation's own reservation) | 'operator' (an explicit
  // settlement selection — an operator decision later generations respect).
  origin: string;
  created_at: number;
}

export interface BankTransactionTable {
  id: Generated<number>;
  // The row's ORIGIN statement — the import that first recorded the
  // movement (issue #399). NULL when that origin statement was detached
  // while the canonical movement survived (shared with another statement, or
  // carrying financial history); provenance lives in
  // bank_transaction_source.
  statement_id: number | null;
  // The ledger bank account the canonical journal is keyed within
  // (issue #399). Backfilled from the origin statement for legacy rows.
  account_id: number | null;
  // Canonical identity scope (issue #399): the bank + its own account
  // reference + the bank's own transaction id. NULL in ANY of the three
  // identity fields means unknown — and unknown identity never merges.
  provider_code: string | null;
  source_account_ref: string | null;
  external_id: string | null;
  // The bank's archive/document reference, kept independently of the
  // transaction id and of the payment reference (issue #399).
  archive_ref: string | null;
  transaction_date: string;
  description: string | null;
  amount: number;
  currency: string;
  source_currency: string | null;
  source_amount: number | null;
  fx_rate: number | null;
  // Separately charged conversion fee (currency minor units); NULL = not evidenced.
  conversion_fee: number | null;
  // The bank's booking date when the statement distinguishes it from the
  // transaction/value date; NULL = not distinguished (issue #403).
  booking_date: string | null;
  // The bank's OWN reported reference-rate observation, as printed —
  // EXPLICITLY UNVERIFIED evidence, never a statutory provenance or a
  // valuation input (issue #403, ADR-0004). NULL = not reported.
  bank_reference_rate: number | null;
  // Decimal places in the bank's PRINTED fx_rate when the source presented
  // it as text; NULL = precision unknown (numeric-only input — never
  // fabricated) (issue #403).
  fx_rate_decimals: number | null;
  counterparty_iban: string | null;
  counterparty_descriptor: string | null;
  reference: string | null;
  status: string;
  created_at: number;
}

// Issue #399: many-statements → one-canonical-transaction provenance.
// Every imported source row that resolved to a canonical transaction is
// recorded here with its own statement, row number and per-source facts.
export interface BankTransactionSourceTable {
  id: Generated<number>;
  bank_transaction_id: number;
  statement_id: number;
  // 1-based row number in the source file; NULL = backfilled legacy row.
  source_row_number: number | null;
  external_id: string | null;
  archive_ref: string | null;
  // JSON per-source facts (dates/description as THIS source recorded them).
  facts: string | null;
  created_at: number;
}

// Issue #399: a same-identity source row whose money facts conflict with the
// canonical transaction — persisted for review, never silently overwriting.
export interface BankImportConflictTable {
  id: Generated<number>;
  account_id: number;
  provider_code: string | null;
  source_account_ref: string | null;
  external_id: string;
  canonical_transaction_id: number;
  statement_id: number;
  source_row_number: number | null;
  // 'amount_mismatch' | 'currency_mismatch'
  kind: string;
  // JSON { canonical, incoming } conflicting facts.
  detail: string;
  // 'open' | 'resolved'
  status: string;
  created_at: number;
}

// Issue #399: an audited, idempotent repair of an already-imported duplicate.
export interface BankDuplicateRepairTable {
  id: Generated<number>;
  // Deterministic '<survivor>:<duplicate>' key — retry idempotency.
  repair_key: string;
  survivor_id: number;
  duplicate_id: number;
  performed_by: string;
  created_at: number;
}

// Issue #399: a removed duplicate's id resolves to its survivor.
export interface BankTransactionAliasTable {
  id: Generated<number>;
  alias_transaction_id: number;
  canonical_transaction_id: number;
  repair_id: number;
  created_at: number;
}

// Reconciliation match: N:M link between a bank transaction and a voucher.
// Match state (unmatched/partial/full) is DERIVED from SUM(amount_matched)
// vs |bank_transaction.amount| — never stored on the transaction itself.
export interface ReconciliationMatchTable {
  id: Generated<number>;
  bank_transaction_id: number;
  voucher_id: number;
  // 'exact' | 'partial' | 'prepayment'
  match_type: string;
  // Positive cents — the matched portion of this link.
  amount_matched: number;
  // 'draft' | 'active' — a draft match is staged behind an Approval and does
  // NOT count toward a voucher's settled total until promoted to active.
  // DB-defaulted to 'active' (optional on insert; behaviour-preserving).
  status: Generated<string>;
  // Provenance: 'invoice_number' | 'counterparty' | 'amount_date' | 'manual'.
  // Informational only — never part of the settlement maths. Null for legacy rows.
  signal: Generated<string | null>;
  // The realized-FX voucher this match posted (multi-currency only), so an
  // unmatch can reverse it. Null for same-currency matches.
  fx_voucher_id: Generated<number | null>;
  // The settlement voucher this match posted at activation (Dr bank / Cr AR,
  // or Dr AP / Cr bank), so an unmatch reverses exactly that voucher
  // (migration 070, ADR-0008). Null for a prepayment match (its cash is
  // already booked by the advance voucher) and for matches activated before
  // migration 070 — those are reported as unposted settlements, never guessed.
  settlement_voucher_id: Generated<number | null>;
  // The CASH this match consumed from its bank line, in base cents
  // (migration 071). Differs from `amount_matched` — booked base at the
  // invoice's rate — whenever a foreign settlement moved the rate. Null for a
  // match activated before migration 071, which is read as having consumed
  // its booked amount.
  cash_base_amount: Generated<number | null>;
  created_at: number;
}

// Approval: a Rules-valid submission held by Policy for a human decision.
// States: pending → approved | rejected | superseded (ADR-0012).
export interface ApprovalTable {
  id: Generated<number>;
  // 'expense' | 'sales_invoice' | 'reconciliation_match'
  object_type: string;
  object_id: number;
  // 'pending' | 'approved' | 'rejected' | 'superseded'
  status: string;
  requested_by: string;
  approved_by: string | null;
  rejected_reason: string | null;
  policy_reason: string | null;
  // FK to the approval that superseded this one.
  superseded_by: number | null;
  created_at: number;
  resolved_at: number | null;
}

// AuditFinding: the persisted output of the AuditAgent — an attention item
// with dynamic severity that drives nag cadence (ADR-0018).
export interface AuditFindingTable {
  id: Generated<number>;
  // 'low' | 'medium' | 'high' | 'critical' — validated by AuditFindingsService
  severity: string;
  // one of the known FindingType kinds — validated by AuditFindingsService
  finding_type: string;
  description: string;
  // one of the known ReferencedObjectType kinds — validated on create
  referenced_object_type: string | null;
  referenced_object_id: number | null;
  // 'open' | 'resolved' | 'snoozed' — moved only via guarded transitions
  status: string;
  created_at: number;
  resolved_at: number | null;
  // lifecycle-transition audit trail (migration 029)
  snoozed_at: number | null;
  transitioned_by: string | null;
  transition_reason: string | null;
  // triage reason classification, persisted at write time (migration 065).
  // One of TriageReasonType; NULL for non-needs_triage findings and legacy rows.
  reason_type: string | null;
}

// Conversation: the durable, auditable thread of Messages on a single channel
// (ADR-0016/ADR-0018). Identified by (channel, thread_key) for deterministic
// router resolution. States: open → closed.
export interface ConversationTable {
  id: Generated<number>;
  // 'telegram' | 'email' | 'slack' | 'api'
  channel: string;
  thread_key: string;
  // 'open' | 'closed'
  status: string;
  created_at: number;
  updated_at: number;
  closed_at: number | null;
}

// Message: one turn in a Conversation — direction, sender, body, threading keys.
export interface MessageTable {
  id: Generated<number>;
  conversation_id: number;
  // 'inbound' | 'outbound'
  direction: string;
  sender: string;
  body: string;
  threading_keys: string | null;
  // DKIM/SPF pass result (email only): 1 = pass, 0 = fail/null.
  dkim_spf_pass: number | null;
  created_at: number;
}

// Artifact: a file bound to a Conversation — inbound attachment, outbound output, or OCR markdown.
export interface ArtifactTable {
  id: Generated<number>;
  conversation_id: number;
  // 'inbound_attachment' | 'outbound_output' | 'ocr_markdown'
  kind: string;
  document_id: number | null;
  storage_path: string;
  // CRC32 checksum of the artifact content (unsigned 32-bit) for change detection.
  crc32: number | null;
  created_at: number;
}

// M:N: Conversation ↔ Document
export interface ConversationDocumentTable {
  conversation_id: number;
  document_id: number;
}

// M:N: Conversation ↔ Business object (Expense, SalesInvoice, etc.)
export interface ConversationBusinessObjectTable {
  conversation_id: number;
  object_type: string;
  object_id: number;
}

// VatReport: an immutable snapshot generated when a reporting period is
// locked. Aggregates vouchers by VAT code into input vs output totals
// (Task 28). merkle_root is NULL until Task 29 computes it.
export interface VatReportTable {
  id: Generated<number>;
  reporting_period_id: number;
  period_name: string;
  start_date: string;
  end_date: string;
  // JSON string: array of VatSummaryLine objects grouped by vat_code.
  vat_summary: string;
  // Total input VAT in base-currency cents (negative = reclaimable).
  total_input_vat: number;
  // Total output VAT in base-currency cents (positive = payable).
  total_output_vat: number;
  // total_output_vat - total_input_vat (positive = net payable).
  total_payable: number;
  // total_input_vat - total_output_vat (positive = net receivable).
  total_receivable: number;
  // JSON string: array of voucher IDs included in this snapshot.
  voucher_ids: string;
  // Merkle root over included vouchers (NULL until computed).
  merkle_root: string | null;
  generated_at: number;
}

// ApiToken: table-backed API tokens for authenticating /api and /admin routes.
// token_hash is the SHA-256 hash of the plaintext token; no plaintext is stored.
export interface ApiTokenTable {
  id: Generated<number>;
  // SHA-256 hash of the plaintext token.
  token_hash: string;
  // Human-readable label (e.g. "init-token", or a device name for sessions).
  label: string | null;
  created_at: Generated<number>;
  // Unix seconds when revoked; NULL = active.
  revoked_at: number | null;
  // Token role: 'static' (CLI/operator), 'enrollment' (one-time QR), 'session' (mobile).
  kind: Generated<string>;
  // Unix seconds when the token expires; NULL = never (static/session).
  expires_at: number | null;
  // Unix seconds when a one-time enrollment token was exchanged; NULL = unused.
  consumed_at: number | null;
}

// AiProposal: operational audit trail for AI-driven posting attempts.
// NOT part of the hash-chained ledger — stores model metadata, confidence,
// and the raw triage result for reproducibility.
export interface AiProposalTable {
  id: Generated<number>;
  business_object_type: string;
  business_object_id: number;
  model_id: string | null;
  model_version: string | null;
  raw_triage_result: string | null;
  ocr_artifact_id: number | null;
  confidence: number | null;
  created_at: number;
}

// Setting: generic key-value store for application configuration.
// Used for LLM model profiles and other tunable parameters.
export interface SettingTable {
  id: Generated<number>;
  key: string;
  value: string;
  updated_at: number;
}

// CreditNote: a "negative invoice" referencing an original sales_invoice or
// expense. kind: 'sales' | 'purchase'. status: 'draft' | 'posted' | 'reversed'.
export interface CreditNoteTable {
  id: Generated<number>;
  // 'sales' | 'purchase'
  kind: string;
  credits_object_type: string;
  credits_object_id: number;
  credit_note_number: string;
  // Gross amount in cents (original currency).
  gross_amount: number;
  // VAT portion in cents (original currency).
  vat_amount: number;
  currency: string;
  tax_point_date: string;
  // 'draft' | 'posted' | 'reversed'
  status: string;
  voucher_id: number | null;
  created_at: number;
  updated_at: number;
}

// AuditLog: append-only operational audit trail for access decisions and
// action points (ADR-0026). Immutable via SQL triggers — NOT hash-chained
// (ADR-0013 is ledger-only).
export interface AuditLogTable {
  id: Generated<number>;
  occurred_at: number;
  actor: string;
  action: string;
  target_type: string | null;
  target_id: number | null;
  outcome: string;
  detail: string | null;
}

// FixedAsset: the lightweight asset register (migration 047, ADR-0035).
// Master data (depreciation parameters); amounts stay sourced from the ledger.
// Mutable — retired_at + disposal_voucher_id are set on disposal.
export interface FixedAssetTable {
  id: Generated<number>;
  name: string;
  // 'vehicle' | 'it_equipment' | 'machinery' | 'furniture'
  asset_class: string;
  acquisition_voucher_id: number;
  // ISO date (YYYY-MM-DD) — drives pro-rata months.
  acquisition_date: string;
  cost_base_minor: number;
  useful_life_years: number;
  residual_value_minor: number;
  // Unix seconds when disposed; NULL = active.
  retired_at: number | null;
  disposal_voucher_id: number | null;
}

// FixedAssetDepreciation: WHICH posted depreciation belongs to WHICH asset
// (migration 075, issue #208).
//
// Attribution metadata OVER the ledger, never a parallel ledger: every row
// names an amount that already exists as an ACCUM_DEPRECIATION_* credit on the
// posted voucher it points at. The annual close posts ONE voucher with one
// line per asset CLASS, so without this table there is no way to tell how much
// of a class's posted depreciation belongs to a single asset — which is what
// made a disposal re-charge depreciation the close had already posted (#208)
// and every asset card deduct its peers' depreciation (#214).
//
// Written inside the SAME transaction as the voucher it attributes, so an
// attributed charge and its ledger lines can never exist apart.
export interface FixedAssetDepreciationTable {
  id: Generated<number>;
  fixed_asset_id: number;
  // The posted voucher carrying the ACCUM_DEPRECIATION_* credit.
  voucher_id: number;
  // Credit-positive: the share of that voucher's contra credit for this asset.
  amount_minor: number;
  // ISO date the charge runs through (the close's period end, or the
  // disposal date) — the asset's accumulated-depreciation high-water mark.
  charge_through_date: string;
  // 'annual_close' | 'disposal_catch_up' | 'legacy_backfill'
  source: string;
  created_at: number;
}

// StatutorySubmissionEvent: append-only, jurisdiction-neutral log of the
// external statutory-filing lifecycle over an immutable snapshot (ADR-0037).
// One row per lifecycle event; filing state is a FOLD over the events (no
// mutable status column). Immutable via BEFORE UPDATE/DELETE triggers
// (ADR-0009). Every `submitted` pins the exact frozen source_snapshot_id.
export interface StatutorySubmissionEventTable {
  id: Generated<number>;
  reporting_period_id: number;
  // Jurisdiction/report identifier, e.g. 'EE_KMD'.
  report_kind: string;
  // The frozen artifact filed — 'vat_report' in v1 (later 'annual_accounts').
  source_snapshot_type: string;
  source_snapshot_id: number;
  // 'prepared' | 'submitted' | 'accepted' | 'rejected'
  //   | 'correction_submitted' | 'correction_accepted'
  event_kind: string;
  // The exact statutory_filing_snapshot version this event identifies (issue
  // #200). NULL for events recorded before migration 068, and for periods
  // whose plugin freezes no filing payload.
  source_payload_id: number | null;
  // e-MTA confirmation id (nullable).
  external_ref: string | null;
  occurred_at: number;
  actor: string;
  note: string | null;
}

// Issue #200: the COMPLETE filing state a period is filed against — the frozen
// `StatutoryReportInput` (declarant identity, signed declaration bases, VAT
// boxes/totals and per-document INF lines) bound to one frozen `vat_report`.
// Append-only via BEFORE UPDATE/DELETE triggers (ADR-0009): a correction
// appends a newer row for the same `vat_report_id`; which version an export
// renders is pinned per submission event (statutory_submission_event
// .source_payload_id), never decided by recency alone.
export interface StatutoryFilingSnapshotTable {
  id: Generated<number>;
  reporting_period_id: number;
  vat_report_id: number;
  // Jurisdiction/report identifier, e.g. 'EE_KMD'.
  report_kind: string;
  // The country whose plugin rendered this filing, frozen so a later
  // organization.country change cannot alter an already-filed artifact.
  country: string;
  // JSON string: the frozen StatutoryReportInput.
  payload: string;
  // Why this row exists: 'lock' | 'reconcile'.
  reason: string;
  created_at: number;
}

export interface MailboxConnectorTable {
  id: Generated<number>;
  channel: 'email_sync' | 'email_push';
  auth_mode: 'password' | 'oauth';
  provider: 'gmail' | 'outlook' | 'imap';
  host: string;
  port: number;
  username: string;
  secret_cipher: string; // AES-256-GCM, base64 "iv:tag:ciphertext"
  folder: Generated<string>; // default 'INBOX'
  uidvalidity: number | null;
  last_uid: Generated<number>; // default 0
  status: Generated<'connected' | 'auth_failed' | 'disconnected' | 'error'>;
  last_synced_at: number | null;
  last_error: string | null;
  created_at: number;
  updated_at: number;
}

export interface BusinessTripTable {
  id: Generated<number>;
  claimant_id: number;
  departure_date: string;
  return_date: string;
  destination_country: string;
  purpose: string | null;
  created_at: number;
  updated_at: number;
}

export interface AllowanceTable {
  id: Generated<number>;
  claimant_id: number;
  trip_id: number | null;
  type: string;
  days: number | null;
  km: number | null;
  input_amount: number | null;
  route_description: string | null;
  gross_amount: number;
  tax_free_amount: number;
  taxable_amount: number;
  currency: Generated<string>;
  breakdown: string | null;
  period_start: string;
  period_end: string | null;
  status: Generated<string>;
  voucher_id: number | null;
  created_at: number;
  updated_at: number;
  // Health/sports eligibility facts (issue #212). All nullable: a pre-existing
  // row never recorded them, and NULL reads as NOT eligible — never as eligible.
  health_category: string | null;
  // 'employee' | 'board_member' | 'other'
  claimant_relation: string | null;
  // WHICH document evidences the expense — an intake Document, or an external
  // reference when the paper lives elsewhere.
  supporting_document_id: number | null;
  supporting_document_ref: string | null;
  // The provider's licence/registration, for the categories that qualify only
  // because a registered provider supplied the service.
  provider_registration: string | null;
  // SQLite boolean (0/1): the benefit is available to every eligible employee.
  offered_to_all_employees: number | null;
  // What was DECIDED at posting time, so a posted claim stays explicable.
  exemption_basis: string | null;
  // The accumulation window the allocation was made against ('2026', '2024-Q3').
  limit_window: string | null;
  // The employer's own tax on the taxable excess, owed ON TOP of the payout.
  fringe_income_tax_amount: Generated<number>;
  fringe_social_tax_amount: Generated<number>;
}

// Prepayment advance: the reconciliation record of ONE posted advance voucher —
// who it belongs to and where the money came from (issue #201). The Voucher
// stays the accounting evidence; this row says what it MEANS.
export interface PrepaymentAdvanceTable {
  id: Generated<number>;
  // The posted advance voucher (one advance per voucher).
  voucher_id: number;
  // 'customer' (liability we owe) | 'supplier' (asset we prepaid).
  kind: string;
  account_code: string;
  // The owning counterparty. NULL = unresolved: visible, but NOT allocatable —
  // an advance is never attributed to whoever happens to ask.
  entity_id: number | null;
  // Source bank provenance.
  bank_transaction_id: number | null;
  original_base_amount: number;
  currency: string;
  // SQLite boolean: 1 = remaining balance UNKNOWN (an unlinked historical
  // draw-down of this kind exists) → reported as unknown and blocked from
  // allocation. Cleared only by explicitly linking those draw-downs.
  needs_review: Generated<number>;
  // 'service' | 'backfill' | 'operator'
  origin: string;
  created_at: number;
  // What the money IS (issue #213): 'taxable_supply' (an advance on an
  // identified supply — the receipt is its tax point) | 'non_taxable_deposit'
  // (a gross liability, no turnover) | 'unresolved' (unclassified and HELD:
  // recorded, but neither allocatable nor settleable).
  tax_treatment: Generated<string>;
  // Jurisdiction VAT code the advance was declared under; NULL unless taxable.
  vat_code: string | null;
  // The rate IN FORCE on the receipt date, in per mille (240 = 24%). Frozen —
  // a later invoice never reprices an earlier advance.
  vat_rate_permille: number | null;
  // Gross base-currency minor units received. `original_base_amount` stays the
  // prepayment LEG (net when taxable), which is what the ledger carries.
  gross_base_amount: number | null;
  // Output VAT declared at the receipt; 0 for a deposit or unresolved receipt.
  vat_base_amount: Generated<number>;
  // WHICH supply this is an advance on — required for a taxable advance.
  supply_description: string | null;
  // The advance/pro-forma document number issued for this payment, if any.
  advance_document_number: string | null;
  // The advance tax point: the day the payment was received.
  advance_tax_point_date: string | null;
  // Set when this advance was reclassified: its voucher was reversed and this
  // names the VAT-bearing advance posted in its place.
  superseded_by_advance_id: number | null;
}

// Prepayment allocation: ONE draw-down — source advance → target invoice, for
// one counterparty, evidenced by one posted allocation voucher. Released (stops
// consuming the advance) exactly when that voucher is reversed, derived from
// `voucher.reverses_id` rather than a second status column.
export interface PrepaymentAllocationTable {
  id: Generated<number>;
  advance_id: number;
  invoice_voucher_id: number;
  // The counterparty both sides shared. NULL only for backfilled rows.
  entity_id: number | null;
  base_amount: number;
  currency: string;
  allocation_voucher_id: number;
  // The advance VAT this draw-down releases (issue #213): the share of the
  // output VAT declared at the receipt that the final invoice now declares
  // itself. 0 for a deposit, an unresolved receipt, or a pre-#213 allocation.
  vat_base_amount: Generated<number>;
  // 'service' | 'backfill' | 'operator'
  origin: string;
  created_at: number;
}

/**
 * One refund of a customer advance (issue #213): the posted refund voucher, the
 * bank line that paid it, and the split it took back. `bank_transaction_id` is
 * UNIQUE, so a retried call cannot refund the same money twice.
 */
export interface PrepaymentRefundTable {
  id: Generated<number>;
  advance_id: number;
  voucher_id: number;
  bank_transaction_id: number;
  net_base_amount: number;
  vat_base_amount: number;
  currency: string;
  // The cancellation/credit document this relief is taken under, and why.
  credit_reference: string;
  reason: string;
  refund_date: string;
  created_at: number;
}

/**
 * An append-only cache of authoritative reference-rate publications
 * (issue #203). One row = one observation: on `rate_date`, `source` published
 * that 1 `base_currency` buys `rate` units of `quote_currency`.
 */
export interface FxReferenceRateTable {
  id: Generated<number>;
  source: string;
  base_currency: string;
  quote_currency: string;
  rate_date: string;
  rate: number;
  fetched_at: number;
}

/**
 * A window of dates the rate authority was actually asked about (issue #203).
 * Separates "we looked and there was nothing" from "we never looked", so a
 * cached older observation is never mistaken for coverage of a later date.
 */
export interface FxRateProbeTable {
  id: Generated<number>;
  source: string;
  base_currency: string;
  quote_currency: string;
  from_date: string;
  to_date: string;
  probed_at: number;
}

/** Stored original create response; nullable fields exist only inside the claim transaction. */
export interface ExpenseCreateOperationTable {
  operation_key: string;
  request_json: string;
  expense_id: number | null;
  response_json: string | null;
  created_at: number;
}
