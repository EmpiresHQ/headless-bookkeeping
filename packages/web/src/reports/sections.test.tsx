import type { Entity } from '../api';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import type { ReactElement } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { sharedKeys } from '../queries/keys';
import { AppToaster } from '../ui/toast';
import {
  InvoiceNumbersSection,
  InPeriodSection,
  StragglersSection,
} from './sections';

vi.mock('../api', async (io) => ({
  ...(await io<typeof import('../api')>()),
  getExpenses: vi.fn(),
  getInvoices: vi.fn(),
  getEntities: vi.fn(),
  getPeriodWarnings: vi.fn(),
  setExpenseDocumentMetadata: vi.fn(),
}));
import {
  getEntities,
  getExpenses,
  getInvoices,
  getPeriodWarnings,
  setExpenseDocumentMetadata,
} from '../api';
import { UnsavedChangesProvider } from '../lib/unsavedChanges';

const PERIOD = {
  id: 7,
  name: '2026-07',
  start_date: '2026-07-01',
  end_date: '2026-07-31',
  status: 'open' as const,
  filed_at: null,
};

const EXPENSES = [
  {
    id: 1,
    supplier_id: 3,
    category: 'rent',
    gross_amount: 122000,
    vat_amount: 22000,
    currency: 'EUR',
    tax_point_date: '2026-07-10',
    status: 'posted',
    reconciled: true,
    supplier_invoice_number: null,
  },
  {
    id: 2,
    supplier_id: 3,
    category: 'rent',
    gross_amount: 122000,
    vat_amount: 22000,
    currency: 'EUR',
    tax_point_date: '2026-07-11',
    status: 'posted',
    reconciled: false,
    supplier_invoice_number: 'A-9',
  },
  {
    id: 3,
    supplier_id: 3,
    category: 'rent',
    gross_amount: 12200,
    vat_amount: 2200,
    currency: 'EUR',
    tax_point_date: '2026-07-12',
    status: 'draft',
    reconciled: false,
    supplier_invoice_number: null,
  },
];

const INVOICES = [
  {
    id: 4,
    customer_id: 9,
    invoice_number: 'INV-12',
    gross_amount: 244000,
    vat_amount: 44000,
    currency: 'EUR',
    tax_point_date: '2026-07-05',
    due_date: null,
    document_id: null,
    status: 'posted',
    sent_at: null,
    supply_type: null,
    service_place_rule: 'general' as const,
    reconciled: false,
  },
];

const ENTITIES: Entity[] = [
  {
    id: 3,
    role: 'supplier',
    country: 'EE',
    name: 'AS Merko Ehitus',
    goods_vs_services: null,
    tax_status: null,
  },
  {
    id: 9,
    role: 'customer',
    country: 'EE',
    name: 'OÜ Klient',
    goods_vs_services: null,
    tax_status: null,
  },
];

beforeEach(() => {
  vi.clearAllMocks();
});

function mount(ui: ReactElement) {
  vi.mocked(getExpenses).mockResolvedValue(EXPENSES as never);
  vi.mocked(getInvoices).mockResolvedValue(INVOICES as never);
  vi.mocked(getEntities).mockResolvedValue(ENTITIES as never);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <UnsavedChangesProvider onUnauthorized={() => undefined}>
        <MemoryRouter>
          <AppToaster />
          {ui}
        </MemoryRouter>
      </UnsavedChangesProvider>
    </QueryClientProvider>,
  );
}

describe('InvoiceNumbersSection', () => {
  it('lists only real gap candidates with supplier titles, and fixes in place', async () => {
    vi.mocked(setExpenseDocumentMetadata).mockResolvedValue({
      id: 1,
      supplier_invoice_number: 'A-183',
    } as never);
    mount(<InvoiceNumbersSection period={PERIOD} />);
    // Only the posted expense without an invoice number needs review.
    expect(
      await screen.findByText('Supplier invoice numbers to add'),
    ).toBeInTheDocument();
    const gapRow = screen.getByRole('button', { name: /AS Merko Ehitus/ });
    expect(screen.queryAllByRole('button', { name: /AS Merko/ })).toHaveLength(
      1,
    );
    // This is document completeness, not a tax eligibility claim:
    expect(
      screen.getByText(/This list checks document completeness/i),
    ).toBeInTheDocument();
    fireEvent.click(gapRow);
    const input = await screen.findByLabelText('Supplier invoice number');
    fireEvent.change(input, { target: { value: 'A-183' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save number' }));
    await waitFor(() =>
      expect(setExpenseDocumentMetadata).toHaveBeenCalledWith(1, {
        supplier_invoice_number: 'A-183',
      }),
    );
    expect(await screen.findByText('Invoice number saved')).toBeInTheDocument();
  });

  it('locked period: gaps are read-only with an explanation, no sheet', async () => {
    mount(
      <InvoiceNumbersSection
        period={{ ...PERIOD, status: 'locked', filed_at: 1751500800 }}
      />,
    );
    expect(
      await screen.findByText('Supplier invoice numbers to add'),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/period is locked — numbers can no longer be edited/i),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /AS Merko Ehitus/ }),
    ).toBeNull();
  });

  it('checked with no gaps: an explicit all-clear line, not silence', async () => {
    vi.mocked(getExpenses).mockResolvedValue([] as never);
    vi.mocked(getEntities).mockResolvedValue([] as never);
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const { container } = render(
      <QueryClientProvider client={qc}>
        <UnsavedChangesProvider onUnauthorized={() => undefined}>
          <MemoryRouter>
            <InvoiceNumbersSection period={PERIOD} />
          </MemoryRouter>
        </UnsavedChangesProvider>
      </QueryClientProvider>,
    );
    expect(
      await screen.findByText(
        'No supplier invoice numbers missing from the recorded purchases in this period.',
      ),
    ).toBeInTheDocument();
    expect(container.textContent).not.toContain('invoice numbers to add');
  });

  it('Fix-invoice-number sheet resets across open/close/reopen', async () => {
    mount(<InvoiceNumbersSection period={PERIOD} />);
    fireEvent.click(
      await screen.findByRole('button', { name: /AS Merko Ehitus/ }),
    );
    fireEvent.change(await screen.findByLabelText('Supplier invoice number'), {
      target: { value: 'INV-HALF' },
    });
    fireEvent.keyDown(document, { key: 'Escape' });
    // Dirty: the guard asks first (issue #250) — discard it.
    fireEvent.click(await screen.findByRole('button', { name: 'Discard' }));
    await waitFor(() =>
      expect(screen.queryByLabelText('Supplier invoice number')).toBeNull(),
    );
    fireEvent.click(screen.getByRole('button', { name: /AS Merko Ehitus/ }));
    expect(await screen.findByLabelText('Supplier invoice number')).toHaveValue(
      '',
    );
  });

  it('the sole gap disappearing does not unmount the still-open fix sheet (last-gap exit)', async () => {
    vi.mocked(getExpenses).mockResolvedValue(EXPENSES as never);
    vi.mocked(getInvoices).mockResolvedValue(INVOICES as never);
    vi.mocked(getEntities).mockResolvedValue(ENTITIES as never);
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={qc}>
        <UnsavedChangesProvider onUnauthorized={() => undefined}>
          <MemoryRouter>
            <AppToaster />
            <InvoiceNumbersSection period={PERIOD} />
          </MemoryRouter>
        </UnsavedChangesProvider>
      </QueryClientProvider>,
    );
    fireEvent.click(
      await screen.findByRole('button', { name: /AS Merko Ehitus/ }),
    );
    await screen.findByLabelText('Supplier invoice number');

    // The gap disappears out from under the still-open sheet — e.g.
    // another operator fixed it, or a plain background refetch settles —
    // WITHOUT this sheet's own close ever running. An early `return null`
    // ahead of the sheet mount (the pre-fix shape) would yank the whole
    // section, including the open sheet, out of the tree along with the
    // now-empty gap list.
    vi.mocked(getExpenses).mockResolvedValue([] as never);
    await act(async () => {
      await qc.invalidateQueries({ queryKey: sharedKeys.expenses });
    });

    await waitFor(() =>
      expect(screen.queryByText('Supplier invoice numbers to add')).toBeNull(),
    );
    // The sheet itself must still be mounted and open — nobody asked it to
    // close, so it must not have been unmounted alongside the gap group.
    expect(
      screen.getByLabelText('Supplier invoice number'),
    ).toBeInTheDocument();
  });
});

describe('StragglersSection', () => {
  it('shows typed rows joined against the shared lists — never the raw description', async () => {
    vi.mocked(getPeriodWarnings).mockResolvedValue([
      {
        type: 'pending_approval',
        object_type: 'expense',
        object_id: 3,
        description: 'Expense #3 (rent, EUR 12200) awaiting approval',
      },
      {
        type: 'unposted_draft',
        object_type: 'sales_invoice',
        object_id: 4,
        description: 'SalesInvoice #INV-12 (EUR 244000) still in draft',
      },
    ] as never);
    mount(<StragglersSection period={PERIOD} />);
    expect(
      await screen.findByText('Not decided in this period'),
    ).toBeInTheDocument();
    // Each bucket opens THIS period's own list (issue #261) — never the
    // global Inbox/Books segment.
    expect(
      await screen.findByRole('link', { name: /1 awaiting approval/ }),
    ).toHaveAttribute('href', '/reports/periods/7/undecided/approvals');
    expect(
      screen.getByRole('link', { name: /1 invoice draft not posted/ }),
    ).toHaveAttribute('href', '/reports/periods/7/undecided/invoice-drafts');
    expect(screen.queryByRole('link', { name: /expense draft/ })).toBeNull();
    // Raw cents from the server description never render (Reality #8):
    expect(screen.queryByText(/EUR 244000/)).toBeNull();
  });

  it('renders nothing for a locked period (warnings are a pre-lock aid)', () => {
    const { container } = mount(
      <StragglersSection
        period={{ ...PERIOD, status: 'locked', filed_at: 1751500800 }}
      />,
    );
    // enabled=false → the query never fires and the section is null synchronously.
    expect(getPeriodWarnings).not.toHaveBeenCalled();
    expect(container.textContent).not.toContain('Not decided');
  });
});

describe('InPeriodSection', () => {
  it('keeps currencies separate, uses effective amounts and excludes cancelled purchases', async () => {
    vi.mocked(getExpenses).mockResolvedValue([
      { ...EXPENSES[0], gross_amount: 12400, effective_gross_amount: 6200 },
      { ...EXPENSES[1], currency: 'USD', gross_amount: 5000 },
      { ...EXPENSES[0], id: 99, cancelled: true, gross_amount: 99900 },
    ]);
    vi.mocked(getInvoices).mockResolvedValue([
      { ...INVOICES[0], currency: 'GBP', gross_amount: 8000 },
    ]);
    vi.mocked(getEntities).mockResolvedValue(ENTITIES);
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <InPeriodSection period={PERIOD} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(
      await screen.findByText('−62.00 € · −50.00 USD · 2'),
    ).toBeInTheDocument();
    expect(screen.getByText('+80.00 GBP · 1')).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: /AS Merko Ehitus.*50.00 USD/ }),
    ).toBeInTheDocument();
    expect(screen.queryByText(/999.00/)).toBeNull();
  });

  it('purchases + sales groups with totals; every row is a Books navigation', async () => {
    mount(<InPeriodSection period={PERIOD} />);
    expect(
      await screen.findByText('Purchases in this period'),
    ).toBeInTheDocument();
    expect(screen.getByText('−2440.00 € · 2')).toBeInTheDocument();
    expect(screen.getByText('Sales in this period')).toBeInTheDocument();
    expect(screen.getByText('+2440.00 € · 1')).toBeInTheDocument();
    // Draft expense 3 is NOT live → excluded from the count above.
    const expenseLinks = screen.getAllByRole('link', {
      name: /AS Merko Ehitus/,
    });
    expect(expenseLinks[0]).toHaveAttribute('href', '/books/expenses/2');
    expect(screen.getByRole('link', { name: /OÜ Klient/ })).toHaveAttribute(
      'href',
      '/books/invoices/4',
    );
    // The ADR-0009 redirect note is present, in human words:
    expect(
      screen.getByText(/re-dated into the next open period/i),
    ).toBeInTheDocument();
  });

  it('renders NOTHING until both lists resolved (no half-totals)', async () => {
    // mount() sets both to resolve — this needs invoices to hang, so it is
    // deliberately NOT used here (its defaults would race the override).
    vi.mocked(getExpenses).mockResolvedValue(EXPENSES as never);
    vi.mocked(getEntities).mockResolvedValue(ENTITIES as never);
    vi.mocked(getInvoices).mockReturnValue(new Promise(() => {})); // never resolves
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={qc}>
        <UnsavedChangesProvider onUnauthorized={() => undefined}>
          <MemoryRouter>
            <InPeriodSection period={PERIOD} />
          </MemoryRouter>
        </UnsavedChangesProvider>
      </QueryClientProvider>,
    );
    // A bare waitFor(getExpenses called) resolves before the (already-
    // resolved) promise settles through React Query's cache + a re-render —
    // gate on the query's actual cache status instead, so the assertion
    // below runs strictly after expenses landed and invoices is still
    // pending (the only window the old either-list gate got wrong).
    await waitFor(() =>
      expect(qc.getQueryState(sharedKeys.expenses)?.status).toBe('success'),
    );
    expect(screen.queryByText(/Purchases in this period/)).toBeNull();
  });
});

// Issue #255: a failed or pending check never reads as "checked — nothing".
function mountWith(
  ui: ReactElement,
  seed?: (qc: QueryClient) => void,
): QueryClient {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  seed?.(qc);
  render(
    <QueryClientProvider client={qc}>
      <UnsavedChangesProvider onUnauthorized={() => undefined}>
        <MemoryRouter>
          <InvoiceNumbersSection period={PERIOD} />
          {ui}
        </MemoryRouter>
      </UnsavedChangesProvider>
    </QueryClientProvider>,
  );
  return qc;
}

describe('check status (issue #255)', () => {
  it('failed warnings/expenses/invoices: each section says so with a scoped Retry; Retry recovers', async () => {
    vi.mocked(getPeriodWarnings).mockRejectedValue(new Error('503 warnings'));
    vi.mocked(getExpenses).mockRejectedValue(new Error('503 expenses'));
    vi.mocked(getInvoices).mockRejectedValue(new Error('503 invoices'));
    vi.mocked(getEntities).mockResolvedValue(ENTITIES as never);
    mountWith(
      <>
        <StragglersSection period={PERIOD} />
        <InPeriodSection period={PERIOD} />
      </>,
    );
    expect(
      await screen.findByText("Couldn't check undecided items — 503 warnings"),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "Couldn't check supplier invoice numbers — 503 expenses",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        /Couldn't check documents dated in this period — 503 (expenses|invoices)/,
      ),
    ).toBeInTheDocument();
    // No all-clear anywhere.
    expect(screen.queryByText(/^None/)).toBeNull();
    expect(
      screen.queryByText(/no supplier invoice numbers missing/),
    ).toBeNull();
    expect(screen.queryByText(/No documents dated/)).toBeNull();

    vi.mocked(getPeriodWarnings).mockResolvedValue([] as never);
    vi.mocked(getExpenses).mockResolvedValue(EXPENSES as never);
    vi.mocked(getInvoices).mockResolvedValue(INVOICES as never);
    for (const b of screen.getAllByRole('button', { name: 'Retry' })) {
      fireEvent.click(b);
    }
    expect(
      await screen.findByText(
        'None — no pending approvals or unposted drafts dated in this period.',
      ),
    ).toBeInTheDocument();
    expect(
      await screen.findByText('Purchases in this period'),
    ).toBeInTheDocument();
    expect(
      screen.getByText('Supplier invoice numbers to add'),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Couldn't check/)).toBeNull();
  });

  it('never-resolving checks show "checking", not an empty section', async () => {
    vi.mocked(getPeriodWarnings).mockReturnValue(new Promise(() => {}));
    vi.mocked(getExpenses).mockReturnValue(new Promise(() => {}));
    vi.mocked(getInvoices).mockReturnValue(new Promise(() => {}));
    vi.mocked(getEntities).mockResolvedValue(ENTITIES as never);
    mountWith(
      <>
        <StragglersSection period={PERIOD} />
        <InPeriodSection period={PERIOD} />
      </>,
    );
    expect(
      await screen.findByText('Checking undecided items…'),
    ).toBeInTheDocument();
    expect(
      screen.getByText('Checking supplier invoice numbers…'),
    ).toBeInTheDocument();
    expect(
      screen.getByText('Checking documents dated in this period…'),
    ).toBeInTheDocument();
  });

  it('checked and empty: explicit all-clear in every section', async () => {
    vi.mocked(getPeriodWarnings).mockResolvedValue([] as never);
    vi.mocked(getExpenses).mockResolvedValue([] as never);
    vi.mocked(getInvoices).mockResolvedValue([] as never);
    vi.mocked(getEntities).mockResolvedValue([] as never);
    mountWith(
      <>
        <StragglersSection period={PERIOD} />
        <InPeriodSection period={PERIOD} />
      </>,
    );
    expect(
      await screen.findByText(
        'None — no pending approvals or unposted drafts dated in this period.',
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText('No documents dated in this period.'),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'No supplier invoice numbers missing from the recorded purchases in this period.',
      ),
    ).toBeInTheDocument();
  });

  it('stale cached EMPTY lists after a failed refresh never show an unqualified all-clear', async () => {
    vi.mocked(getPeriodWarnings).mockRejectedValue(new Error('503'));
    vi.mocked(getExpenses).mockRejectedValue(new Error('503'));
    vi.mocked(getInvoices).mockRejectedValue(new Error('503'));
    vi.mocked(getEntities).mockResolvedValue([] as never);
    mountWith(
      <>
        <StragglersSection period={PERIOD} />
        <InPeriodSection period={PERIOD} />
      </>,
      (qc) => {
        // Cached empties, already stale → the mount refetch fails.
        qc.setQueryData(['reports', 'warnings', PERIOD.id], [], {
          updatedAt: 1,
        });
        qc.setQueryData(sharedKeys.expenses, [], { updatedAt: 1 });
        qc.setQueryData(sharedKeys.invoices, [], { updatedAt: 1 });
      },
    );
    expect(
      await screen.findByText(/Couldn't refresh undecided items — 503/),
    ).toBeInTheDocument();
    expect(
      await screen.findByText(
        /Couldn't refresh supplier invoice numbers — 503/,
      ),
    ).toBeInTheDocument();
    expect(
      await screen.findByText(
        /Couldn't refresh documents dated in this period — 503/,
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'None in the last loaded result — not confirmed current.',
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        /No missing supplier invoice numbers in the last loaded result; not confirmed/,
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        /No documents dated in this period in the last loaded result — not confirmed current/,
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/^None — no pending/)).toBeNull();
    expect(screen.queryByText('No documents dated in this period.')).toBeNull();
    expect(
      screen.queryByText(/no supplier invoice numbers missing in this period/),
    ).toBeNull();
  });

  it('cached rows stay visible under a failed refresh (not replaced by an error)', async () => {
    vi.mocked(getExpenses).mockRejectedValue(new Error('503'));
    vi.mocked(getInvoices).mockRejectedValue(new Error('503'));
    vi.mocked(getEntities).mockResolvedValue(ENTITIES as never);
    mountWith(<InPeriodSection period={PERIOD} />, (qc) => {
      qc.setQueryData(sharedKeys.expenses, EXPENSES, { updatedAt: 1 });
      qc.setQueryData(sharedKeys.invoices, INVOICES, { updatedAt: 1 });
    });
    expect(
      await screen.findByText(
        /Couldn't refresh documents dated in this period/,
      ),
    ).toBeInTheDocument();
    expect(screen.getByText('Purchases in this period')).toBeInTheDocument();
  });
});
