import {
  fmtCents,
  type DocumentArchiveRow,
  type Expense,
  type SalesInvoice,
} from '../api';
import {
  inRange,
  isCalendarDate,
  totalsByCurrency,
  type CurrencyTotal,
} from '../books/listOrder';
import { currencyMark } from '../lib/money';
import {
  matchesStatus,
  STATUS_FILTERS,
  type StatusFilter,
} from '../queries/books';

/**
 * The unified Documents register (rollout packet 03). Pure model: one row
 * per business object — an acquisition (expense) and a sale (sales invoice)
 * are different identities even when their numeric ids collide — plus the
 * URL-backed filters, pagination window, currency-separated totals and the
 * source-document mapping. The screen only renders this.
 *
 * Nothing here computes cash, profit or a cross-currency figure: totals are
 * per kind and per currency, and amounts are the object's own currency.
 */

export type RegisterKind = 'acquisition' | 'sale';

export type RegisterType = 'all' | 'acquisitions' | 'sales';
export const REGISTER_TYPES: readonly RegisterType[] = [
  'all',
  'acquisitions',
  'sales',
];

export const PAGE_SIZES = [10, 25, 50] as const;
export type PageSize = (typeof PAGE_SIZES)[number];

export interface RegisterRow {
  /** Business identity: `expense:1` is NOT `invoice:1`. */
  key: string;
  kind: RegisterKind;
  id: number;
  /** The existing detail route that owns this object. */
  to: string;
  /** Business date the register orders and filters on (tax point). */
  date: string;
  /** Supplier invoice number / sales invoice number, when recorded. */
  number: string | null;
  counterpartyId: number | null;
  /** `effective_gross_amount ?? gross_amount`, in the row's own currency. */
  amountCents: number;
  currency: string;
  status: string;
  reconciled: boolean;
  cancelled: boolean;
  /** Authoritative source identity; sales prefer current PDF. Undefined
   * only for older expense responses that require an archive fallback. */
  sourceDocumentId: number | null | undefined;
}

/** Newest first, ties broken deterministically by id and then kind, so
 *  equal dates (and colliding ids across the two types) still sort the same
 *  way on every load. Returns a new array; query data is never sorted. */
export function registerRows(
  expenses: readonly Expense[],
  invoices: readonly SalesInvoice[],
): RegisterRow[] {
  const rows: RegisterRow[] = [
    ...expenses.map((e) => ({
      key: `expense:${e.id}`,
      kind: 'acquisition' as const,
      id: e.id,
      to: `/books/expenses/${e.id}`,
      date: e.tax_point_date,
      number: e.supplier_invoice_number,
      counterpartyId: e.supplier_id,
      amountCents: e.effective_gross_amount ?? e.gross_amount,
      currency: e.currency,
      status: e.status,
      reconciled: e.reconciled,
      cancelled: e.cancelled === true,
      sourceDocumentId: e.document_id,
    })),
    ...invoices.map((i) => ({
      key: `invoice:${i.id}`,
      kind: 'sale' as const,
      id: i.id,
      to: `/books/invoices/${i.id}`,
      date: i.tax_point_date,
      number: i.invoice_number,
      counterpartyId: i.customer_id,
      amountCents: i.gross_amount,
      currency: i.currency,
      status: i.status,
      reconciled: i.reconciled,
      cancelled: false,
      sourceDocumentId: i.current_document_id ?? i.document_id ?? null,
    })),
  ];
  return rows.sort(
    (a, b) =>
      b.date.localeCompare(a.date) ||
      b.id - a.id ||
      a.kind.localeCompare(b.kind),
  );
}

const norm = (s: string) => s.toLowerCase().trim().replace(/\s+/g, ' ');

/** Search matches the counterparty's name and the invoice number only —
 *  the fields the packet names, nothing inferred. */
export function matchesRegisterQuery(
  row: RegisterRow,
  q: string,
  counterpartyName: string,
): boolean {
  const needle = norm(q);
  if (needle === '') return true;
  return [counterpartyName, row.number ?? ''].some((hay) =>
    norm(hay).includes(needle),
  );
}

export interface RegisterQuery {
  counterpartyId: number | null;
  type: RegisterType;
  q: string;
  status: StatusFilter;
  /** The entered bounds (valid calendar dates) — kept visible even when the
   *  range cannot be applied. */
  from: string | null;
  to: string | null;
  /** The entered value is present but not a calendar date (not applied). */
  fromInvalid: boolean;
  toInvalid: boolean;
  /** Both bounds valid but From is after To (the range is not applied). */
  reversed: boolean;
  includeCancelled: boolean;
  /** 1-based, as requested (the page window clamps it). */
  page: number;
  pageSize: PageSize;
}

const intParam = (raw: string | null, min: number): number | null => {
  if (raw === null || !/^\d+$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n >= min ? n : null;
};

const dateParam = (raw: string | null): string | null =>
  raw !== null && raw !== '' && isCalendarDate(raw) ? raw : null;

/** Parse the register's URL. Unknown values fall back to the default — the
 *  screen never claims a restriction it did not apply. */
export function parseRegisterQuery(params: URLSearchParams): RegisterQuery {
  const rawType = params.get('type');
  const rawStatus = params.get('status');
  const rawSize = intParam(params.get('size'), 1);
  const rawFrom = params.get('from');
  const rawTo = params.get('to');
  const fromInvalid =
    rawFrom !== null && rawFrom !== '' && !isCalendarDate(rawFrom);
  const toInvalid = rawTo !== null && rawTo !== '' && !isCalendarDate(rawTo);
  const from = dateParam(rawFrom);
  const to = dateParam(rawTo);
  const reversed = from !== null && to !== null && from > to;
  return {
    counterpartyId: intParam(params.get('counterparty'), 1),
    type: REGISTER_TYPES.includes(rawType as RegisterType)
      ? (rawType as RegisterType)
      : 'all',
    q: params.get('q') ?? '',
    status: STATUS_FILTERS.includes(rawStatus as StatusFilter)
      ? (rawStatus as StatusFilter)
      : 'all',
    from,
    to,
    fromInvalid,
    toInvalid,
    reversed,
    includeCancelled: params.get('cancelled') === '1',
    page: intParam(params.get('page'), 1) ?? 1,
    pageSize:
      rawSize !== null && (PAGE_SIZES as readonly number[]).includes(rawSize)
        ? (rawSize as PageSize)
        : 10,
  };
}

/** What the operator must be told about the entered range: a reversed
 *  range or a value that is not a date is NOT applied, but the input stays
 *  visible and the message says why. */
export function rangeProblem(query: RegisterQuery): string | null {
  if (query.reversed) {
    return 'From is after To — the date range is not applied.';
  }
  if (query.fromInvalid) {
    return 'The From value is not a date — not applied.';
  }
  if (query.toInvalid) {
    return 'The To value is not a date — not applied.';
  }
  return null;
}

export function filterRegister(
  rows: readonly RegisterRow[],
  query: RegisterQuery,
  counterpartyName: (row: RegisterRow) => string,
): RegisterRow[] {
  return rows.filter(
    (r) =>
      (query.counterpartyId === null ||
        r.counterpartyId === query.counterpartyId) &&
      (query.includeCancelled || !r.cancelled) &&
      (query.type === 'all' ||
        (query.type === 'acquisitions' && r.kind === 'acquisition') ||
        (query.type === 'sales' && r.kind === 'sale')) &&
      inRange(r.date, {
        from: query.reversed ? null : query.from,
        to: query.reversed ? null : query.to,
      }) &&
      matchesStatus(r, query.status) &&
      matchesRegisterQuery(r, query.q, counterpartyName(r)),
  );
}

export interface PageWindow {
  /** The page actually shown (1-based, clamped to the result count). */
  page: number;
  pageCount: number;
  start: number;
  end: number;
}

/** Clamp the requested page onto the result count: a page that is out of
 *  range after a deletion (or a hand-edited URL) shows the last page. */
export function pageWindow(
  total: number,
  pageSize: number,
  requestedPage: number,
): PageWindow {
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(Math.max(1, requestedPage), pageCount);
  const start = (page - 1) * pageSize;
  return { page, pageCount, start, end: Math.min(start + pageSize, total) };
}

export interface RegisterTotals {
  acquisitions: CurrencyTotal[];
  sales: CurrencyTotal[];
}

/** Per-kind, per-currency totals over the FILTERED rows. Kinds are never
 *  combined and currencies are never converted or netted. */
export function registerTotals(rows: readonly RegisterRow[]): RegisterTotals {
  const of = (kind: RegisterKind) => rows.filter((r) => r.kind === kind);
  return {
    acquisitions: totalsByCurrency(
      of('acquisition'),
      (r) => r.amountCents,
      (r) => r.currency,
    ),
    sales: totalsByCurrency(
      of('sale'),
      (r) => r.amountCents,
      (r) => r.currency,
    ),
  };
}

/** '1234.00 € · 40.00 USD' — magnitudes only, one figure per currency. */
export const formatNeutralTotals = (totals: readonly CurrencyTotal[]): string =>
  totals
    .map((t) =>
      Number.isSafeInteger(t.cents)
        ? `${fmtCents(Math.abs(t.cents))} ${currencyMark(t.currency)}`
        : `Total exceeds exact range (${t.currency})`,
    )
    .join(' · ');

// ── Source documents ──────────────────────────────────────────────────────

/**
 * Lowest document id per acquisition, from the archive's own `expense_id`
 * link. Never derived from a supplier name, filename or amount. Sorted by
 * id so several archived files for one expense resolve the same way every
 * time.
 */
export function archiveSourceMap(
  rows: readonly DocumentArchiveRow[],
): Map<number, number> {
  const byExpense = new Map<number, number>();
  for (const doc of [...rows].sort((a, b) => a.id - b.id)) {
    if (doc.expense_id !== null && !byExpense.has(doc.expense_id)) {
      byExpense.set(doc.expense_id, doc.id);
    }
  }
  return byExpense;
}

export type SourceState =
  | { state: 'ready'; documentId: number }
  /** The object is known to have no linked source document. */
  | { state: 'none' }
  /** The archive read has not answered (or failed): missing is NOT claimed. */
  | { state: 'unknown'; reason: 'loading' | 'unavailable' };

export interface ArchiveState {
  status: 'pending' | 'error' | 'ready';
  byExpenseId: ReadonlyMap<number, number>;
}

export function sourceFor(
  row: RegisterRow,
  archive: ArchiveState,
): SourceState {
  if (row.sourceDocumentId !== undefined) {
    return row.sourceDocumentId !== null
      ? { state: 'ready', documentId: row.sourceDocumentId }
      : { state: 'none' };
  }
  if (archive.status === 'pending') {
    return { state: 'unknown', reason: 'loading' };
  }
  if (archive.status === 'error') {
    return { state: 'unknown', reason: 'unavailable' };
  }
  const id = archive.byExpenseId.get(row.id);
  return id !== undefined
    ? { state: 'ready', documentId: id }
    : { state: 'none' };
}
