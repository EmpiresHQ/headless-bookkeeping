import { describe, expect, it } from 'vitest';
import type { DocumentArchiveRow, Expense, SalesInvoice } from '../api';
import {
  archiveSourceMap,
  filterRegister,
  formatNeutralTotals,
  pageWindow,
  parseRegisterQuery,
  registerRows,
  registerTotals,
  rangeProblem,
  sourceFor,
  type RegisterQuery,
} from './register';

const expense = (id: number, over: Partial<Expense> = {}): Expense => ({
  id,
  supplier_id: 7,
  category: 'software',
  gross_amount: 24800,
  vat_amount: 0,
  currency: 'EUR',
  tax_point_date: '2026-11-27',
  supplier_invoice_number: `E-${id}`,
  status: 'posted',
  reconciled: false,
  ...over,
});

const invoice = (
  id: number,
  over: Partial<SalesInvoice> = {},
): SalesInvoice => ({
  id,
  customer_id: 9,
  invoice_number: `INV-${id}`,
  gross_amount: 372000,
  vat_amount: 0,
  currency: 'EUR',
  tax_point_date: '2026-11-28',
  due_date: null,
  document_id: null,
  status: 'posted',
  sent_at: null,
  supply_type: null,
  service_place_rule: 'general',
  reconciled: false,
  ...over,
});

const archiveRow = (
  id: number,
  expenseId: number | null,
): DocumentArchiveRow => ({
  id,
  filename: `scan-${id}.pdf`,
  mime_type: 'application/pdf',
  size_bytes: 10,
  status: 'processed',
  processing_since: null,
  created_at: id,
  preview_path: null,
  channel: null,
  reason: null,
  reason_type: null,
  expense_id: expenseId,
  supplier_name: null,
  claimant_name: null,
  expense_status: null,
});

const naming = (row: { counterpartyId: number | null }) =>
  row.counterpartyId === null
    ? 'No supplier'
    : `Supplier ${row.counterpartyId}`;

const query = (over: Partial<RegisterQuery> = {}): RegisterQuery => ({
  counterpartyId: null,
  type: 'all',
  q: '',
  status: 'all',
  from: null,
  to: null,
  fromInvalid: false,
  toInvalid: false,
  reversed: false,
  includeCancelled: false,
  page: 1,
  pageSize: 10,
  ...over,
});

describe('registerRows', () => {
  it('keeps expense:1 and invoice:1 as distinct identities', () => {
    const rows = registerRows([expense(1)], [invoice(1)]);
    expect(rows.map((r) => r.key).sort()).toEqual(['expense:1', 'invoice:1']);
    expect(rows.map((r) => r.to).sort()).toEqual([
      '/books/expenses/1',
      '/books/invoices/1',
    ]);
  });

  it('uses the effective amount of a credited expense and keeps currencies apart', () => {
    const rows = registerRows(
      [expense(1, { effective_gross_amount: 10000 }), expense(2)],
      [],
    );
    expect(rows.find((r) => r.key === 'expense:1')).toMatchObject({
      amountCents: 10000,
      currency: 'EUR',
    });
    expect(rows.find((r) => r.key === 'expense:2')?.amountCents).toBe(24800);
  });

  it('orders newest first deterministically and never mutates the input', () => {
    const expenses = [
      expense(1, { tax_point_date: '2026-11-20' }),
      expense(2, { tax_point_date: '2026-11-28' }),
    ];
    const rows = registerRows(expenses, [
      invoice(1, { tax_point_date: '2026-11-28' }),
    ]);
    expect(rows.map((r) => r.key)).toEqual([
      'expense:2', // same date, higher id first
      'invoice:1',
      'expense:1',
    ]);
    expect(expenses.map((e) => e.id)).toEqual([1, 2]);
  });

  it('takes the sales source from the invoice, never from a name', () => {
    const rows = registerRows(
      [expense(1)],
      [
        invoice(2, { document_id: 50, current_document_id: 51 }),
        invoice(3, { document_id: 52 }),
        invoice(4),
      ],
    );
    expect(rows.find((r) => r.key === 'invoice:2')?.sourceDocumentId).toBe(51);
    expect(rows.find((r) => r.key === 'invoice:3')?.sourceDocumentId).toBe(52);
    expect(
      rows.find((r) => r.key === 'invoice:4')?.sourceDocumentId,
    ).toBeNull();
    // Older responses without the source field remain unknown, not explicit null.
    expect(
      rows.find((r) => r.key === 'expense:1')?.sourceDocumentId,
    ).toBeUndefined();
  });
});

describe('filterRegister', () => {
  const rows = registerRows(
    [
      expense(1, { status: 'draft' }),
      expense(2, { status: 'posted', supplier_invoice_number: 'ACME-7' }),
      expense(3, { cancelled: true }),
      expense(4, { status: 'reversed' }),
    ],
    [invoice(5, { status: 'draft' }), invoice(6, { customer_id: null })],
  );

  it('excludes cancelled acquisitions unless asked for', () => {
    expect(
      filterRegister(rows, query(), naming).some((r) => r.key === 'expense:3'),
    ).toBe(false);
    expect(
      filterRegister(rows, query({ includeCancelled: true }), naming).some(
        (r) => r.key === 'expense:3',
      ),
    ).toBe(true);
  });

  it('separates acquisitions from sales by type', () => {
    const acquisitions = filterRegister(
      rows,
      query({ type: 'acquisitions' }),
      naming,
    );
    expect(acquisitions.every((r) => r.kind === 'acquisition')).toBe(true);
    const sales = filterRegister(rows, query({ type: 'sales' }), naming);
    expect(sales.map((r) => r.key)).toEqual(['invoice:6', 'invoice:5']);
  });

  it('uses the API status states, including corrected for reversed', () => {
    expect(
      filterRegister(rows, query({ status: 'corrected' }), naming).map(
        (r) => r.key,
      ),
    ).toEqual(['expense:4']);
    expect(
      filterRegister(rows, query({ status: 'draft' }), naming).map(
        (r) => r.key,
      ),
    ).toEqual(['invoice:5', 'expense:1']);
  });

  it('searches the counterparty name and the invoice number, not the amount', () => {
    const byName = filterRegister(rows, query({ q: 'supplier 7' }), naming);
    expect(byName.map((r) => r.key).sort()).toEqual([
      'expense:1',
      'expense:2',
      'expense:4',
    ]);
    // The fixture names are 'Supplier 7' / 'No supplier': the number matches.
    expect(
      filterRegister(rows, query({ q: 'acme' }), naming).map((r) => r.key),
    ).toEqual(['expense:2']);
    expect(filterRegister(rows, query({ q: '248' }), naming)).toEqual([]);
  });

  it('applies a calendar range inclusively', () => {
    expect(
      filterRegister(rows, query({ from: '2026-11-28' }), naming).map(
        (r) => r.key,
      ),
    ).toEqual(['invoice:6', 'invoice:5']);
    expect(
      filterRegister(
        rows,
        query({ from: '2026-11-27', to: '2026-11-27' }),
        naming,
      ).map((r) => r.key),
    ).toEqual(['expense:4', 'expense:2', 'expense:1']);
  });
});

describe('totals', () => {
  it('totals acquisitions and sales separately, by currency, never netted', () => {
    const rows = registerRows(
      [
        expense(1, { gross_amount: 24800 }),
        expense(2, { gross_amount: 4000, currency: 'USD' }),
      ],
      [invoice(3, { gross_amount: 372000 })],
    );
    const totals = registerTotals(rows);
    expect(formatNeutralTotals(totals.acquisitions)).toBe(
      '248.00 € · 40.00 USD',
    );
    expect(formatNeutralTotals(totals.sales)).toBe('3720.00 €');
    // No cross-kind, cross-currency figure exists to display.
    expect(formatNeutralTotals([...totals.acquisitions, ...totals.sales])).toBe(
      '248.00 € · 40.00 USD · 3720.00 €',
    );
  });
});

describe('pagination', () => {
  it('clamps an out-of-range page onto the results', () => {
    expect(pageWindow(12, 10, 99)).toEqual({
      page: 2,
      pageCount: 2,
      start: 10,
      end: 12,
    });
    expect(pageWindow(0, 10, 3)).toEqual({
      page: 1,
      pageCount: 1,
      start: 0,
      end: 0,
    });
    expect(pageWindow(50, 25, 2)).toEqual({
      page: 2,
      pageCount: 2,
      start: 25,
      end: 50,
    });
  });
});

describe('parseRegisterQuery', () => {
  it('defaults every unknown value instead of applying it', () => {
    const q = parseRegisterQuery(
      new URLSearchParams({
        type: 'everything',
        status: 'deleted',
        from: 'not-a-date',
        to: '2026-02-30',
        page: '-2',
        size: '37',
      }),
    );
    expect(q).toEqual(query({ fromInvalid: true, toInvalid: true }));
  });

  it('parses valid restrictions, page and size', () => {
    const q = parseRegisterQuery(
      new URLSearchParams({
        type: 'sales',
        q: 'acme',
        status: 'draft',
        from: '2026-11-01',
        to: '2026-11-30',
        cancelled: '1',
        page: '3',
        size: '25',
      }),
    );
    expect(q).toEqual(
      query({
        type: 'sales',
        q: 'acme',
        status: 'draft',
        from: '2026-11-01',
        to: '2026-11-30',
        includeCancelled: true,
        page: 3,
        pageSize: 25,
      }),
    );
  });

  it('keeps a reversed range visible and says it is not applied', () => {
    const q = parseRegisterQuery(
      new URLSearchParams({ from: '2026-12-01', to: '2026-11-01' }),
    );
    // The entered bounds stay (a date input shows them again) …
    expect(q.from).toBe('2026-12-01');
    expect(q.to).toBe('2026-11-01');
    expect(q.reversed).toBe(true);
    // … and the reason is stated, not silently dropped.
    expect(rangeProblem(q)).toBe(
      'From is after To — the date range is not applied.',
    );
    // Nothing can be in a reversed range: it does not filter rows.
    const rows = registerRows(
      [expense(1, { tax_point_date: '2026-11-15' })],
      [],
    );
    expect(filterRegister(rows, { ...q }, naming)).toHaveLength(1);
  });

  it('reports a non-date bound and keeps the valid one', () => {
    const q = parseRegisterQuery(
      new URLSearchParams({ from: '2026-02-30', to: '2026-11-30' }),
    );
    expect(q.from).toBeNull();
    expect(q.fromInvalid).toBe(true);
    expect(q.to).toBe('2026-11-30');
    expect(rangeProblem(q)).toBe('The From value is not a date — not applied.');
  });
});

describe('source documents', () => {
  const byExpenseId = archiveSourceMap([
    archiveRow(9, 1),
    archiveRow(4, 1),
    archiveRow(7, null),
    archiveRow(6, 2),
  ]);

  it('maps the lowest archive document id per acquisition only', () => {
    expect(byExpenseId.get(1)).toBe(4);
    expect(byExpenseId.get(2)).toBe(6);
    expect(byExpenseId.has(7)).toBe(false);
  });

  it('falls back to the invoice document and never claims a missing source before the archive answers', () => {
    const rows = registerRows(
      [expense(1), expense(3)],
      [invoice(2, { document_id: 50 })],
    );
    const at = (key: string) => rows.find((r) => r.key === key)!;
    const sale = at('invoice:2');
    const acq = at('expense:1');
    const missing = at('expense:3');
    const ready = { status: 'ready' as const, byExpenseId };
    expect(sourceFor(sale, ready)).toEqual({ state: 'ready', documentId: 50 });
    expect(sourceFor(acq, ready)).toEqual({ state: 'ready', documentId: 4 });
    expect(sourceFor(missing, ready)).toEqual({ state: 'none' });
    expect(sourceFor(missing, { status: 'pending', byExpenseId })).toEqual({
      state: 'unknown',
      reason: 'loading',
    });
    expect(sourceFor(missing, { status: 'error', byExpenseId })).toEqual({
      state: 'unknown',
      reason: 'unavailable',
    });
    // A sale's own document id needs no archive.
    expect(sourceFor(sale, { status: 'error', byExpenseId })).toEqual({
      state: 'ready',
      documentId: 50,
    });
  });
});

it('uses the expense source identity even when the archive reverse join only names a newer duplicate', () => {
  const rows = registerRows(
    [expense(1, { document_id: 77 }), expense(2, { document_id: 77 })],
    [],
  );
  const archive = { status: 'ready' as const, byExpenseId: new Map([[2, 77]]) };
  expect(rows.map((r) => sourceFor(r, archive))).toEqual([
    { state: 'ready', documentId: 77 },
    { state: 'ready', documentId: 77 },
  ]);
  expect(
    sourceFor(
      registerRows([expense(1, { document_id: null })], [])[0],
      archive,
    ),
  ).toEqual({ state: 'none' });
});
it('does not present an inexact integer total as money', () => {
  expect(
    formatNeutralTotals([
      { currency: 'EUR', cents: Number.MAX_SAFE_INTEGER + 1 },
    ]),
  ).toBe('Total exceeds exact range (EUR)');
});

it('counterparty drilldown uses identity rather than an ambiguous name', () => {
  const rows = registerRows(
    [expense(1, { supplier_id: 7 }), expense(2, { supplier_id: 8 })],
    [],
  );
  const q = parseRegisterQuery(new URLSearchParams('counterparty=7'));
  expect(
    filterRegister(rows, q, () => 'Same Company').map((r) => r.id),
  ).toEqual([1]);
});
