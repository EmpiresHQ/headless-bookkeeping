import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { RouterProvider, createMemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  getExpenses: vi.fn(),
  getInvoices: vi.fn(),
  getEntities: vi.fn(),
  getDocuments: vi.fn(),
  fetchDocumentPreviewObjectUrl: vi.fn(),
  openSignedDocument: vi.fn(),
}));

import * as api from '../api';
import { ResultLogProvider } from '../lib/resultLog';
import { UnsavedChangesProvider } from '../lib/unsavedChanges';
import { DocumentsScreen } from './DocumentsScreen';

const expense = (id: number, over: Partial<api.Expense> = {}): api.Expense => ({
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
  over: Partial<api.SalesInvoice> = {},
): api.SalesInvoice => ({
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
): api.DocumentArchiveRow => ({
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

function mount(url = '/documents') {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const router = createMemoryRouter(
    [{ path: '/documents', element: <DocumentsScreen /> }],
    { initialEntries: [url] },
  );
  render(
    <QueryClientProvider client={client}>
      <UnsavedChangesProvider onUnauthorized={() => undefined}>
        <ResultLogProvider>
          <RouterProvider router={router} />
        </ResultLogProvider>
      </UnsavedChangesProvider>
    </QueryClientProvider>,
  );
  return router;
}

const recordLinks = () =>
  screen
    .getAllByRole('link')
    .filter((a) =>
      /^\/books\/(expenses|invoices)\//.test(a.getAttribute('href') ?? ''),
    );

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(api.getExpenses).mockResolvedValue([]);
  vi.mocked(api.getInvoices).mockResolvedValue([]);
  vi.mocked(api.getEntities).mockResolvedValue([]);
  vi.mocked(api.getDocuments).mockResolvedValue([]);
  vi.mocked(api.fetchDocumentPreviewObjectUrl).mockImplementation(
    async (id: number) => `blob:thumb-${id}`,
  );
});

describe('DocumentsScreen', () => {
  it.each(['loading', 'failed'] as const)(
    'does not present %s sales as a complete empty total',
    async (state) => {
      vi.mocked(api.getExpenses).mockResolvedValue([expense(1)]);
      if (state === 'loading')
        vi.mocked(api.getInvoices).mockReturnValue(new Promise(() => {}));
      else
        vi.mocked(api.getInvoices).mockRejectedValue(
          new Error('Sales unavailable'),
        );
      mount();
      await screen.findByRole('link', { name: /E-1/ });
      await waitFor(() =>
        expect(
          within(
            screen.getByRole('group', { name: 'Document totals' }),
          ).getByText('Sales', { selector: 'span' }),
        ).toHaveTextContent(
          state === 'loading' ? /Sales.*loading/i : /Sales.*unavailable/i,
        ),
      );
      expect(
        screen.queryByText(/Totals for all matching documents across pages/),
      ).toBeNull();
      expect(recordLinks()).toHaveLength(1);
    },
  );

  it('keeps acquisition-only totals complete when the excluded sales source fails', async () => {
    vi.mocked(api.getExpenses).mockResolvedValue([expense(1)]);
    vi.mocked(api.getInvoices).mockRejectedValue(
      new Error('Sales unavailable'),
    );
    mount('/documents?type=acquisitions');
    await screen.findByRole('link', { name: /E-1/ });
    expect(await screen.findByText('Showing 1–1 of 1 documents')).toBeVisible();
    expect(
      await screen.findByText(/Totals for all matching documents across pages/),
    ).toBeVisible();
    expect(
      within(screen.getByRole('group', { name: 'Document totals' })).getByText(
        'Sales',
        { selector: 'span' },
      ),
    ).toHaveTextContent(/not included/i);
    expect(
      within(screen.getByRole('group', { name: 'Document totals' })).getByText(
        'Acquisitions',
        { selector: 'span' },
      ),
    ).toHaveTextContent('248.00 €');
  });

  it('lists both kinds with their own detail routes and an explicit count', async () => {
    vi.mocked(api.getExpenses).mockResolvedValue([expense(1)]);
    vi.mocked(api.getInvoices).mockResolvedValue([invoice(1)]);
    mount();

    expect(
      await screen.findByRole('heading', { name: 'Documents' }),
    ).toBeInTheDocument();
    expect(
      await screen.findByText('Showing 1–2 of 2 documents'),
    ).toBeInTheDocument();
    const links = recordLinks();
    expect(links.map((a) => a.getAttribute('href'))).toEqual([
      '/books/invoices/1', // newer tax point
      '/books/expenses/1',
    ]);
    expect(links[0]).toHaveTextContent('INV-1');
    expect(links[1]).toHaveTextContent('E-1');
    // Currency is on every amount (the row and the register totals).
    expect(screen.getAllByText('3720.00 €').length).toBeGreaterThan(0);
    expect(screen.getAllByText('248.00 €').length).toBeGreaterThan(0);
  });

  it('applies the type tab, status and search from the URL', async () => {
    vi.mocked(api.getExpenses).mockResolvedValue([
      expense(1, { status: 'draft', supplier_invoice_number: 'ACME-7' }),
      expense(2, { status: 'posted' }),
    ]);
    vi.mocked(api.getInvoices).mockResolvedValue([invoice(3)]);
    mount('/documents?type=acquisitions&status=draft&q=acme');

    await screen.findByText('Showing 1–1 of 1 documents');
    expect(recordLinks().map((a) => a.getAttribute('href'))).toEqual([
      '/books/expenses/1',
    ]);
    expect(screen.getByRole('radio', { name: 'Acquisitions' })).toBeChecked();
  });

  it('shows and clears the counterparty identity filter from a directory drilldown', async () => {
    vi.mocked(api.getExpenses).mockResolvedValue([
      expense(1, { supplier_id: 7 }),
      expense(2, { supplier_id: 8 }),
    ]);
    const router = mount('/documents?counterparty=7');
    await screen.findByText('Showing 1–1 of 1 documents');
    expect(screen.getByText('Counterparty: #7')).toBeInTheDocument();
    await userEvent.click(
      screen.getByRole('button', { name: 'Clear counterparty' }),
    );
    await screen.findByText('Showing 1–2 of 2 documents');
    expect(router.state.location.search).not.toContain('counterparty');
  });

  it('hides cancelled acquisitions until asked for them', async () => {
    vi.mocked(api.getExpenses).mockResolvedValue([
      expense(1),
      expense(2, { cancelled: true }),
    ]);
    mount();

    await screen.findByText('Showing 1–1 of 1 documents');
    expect(recordLinks()).toHaveLength(1);

    await userEvent.click(
      screen.getByRole('checkbox', { name: 'Include cancelled' }),
    );
    expect(
      await screen.findByText('Showing 1–2 of 2 documents'),
    ).toBeInTheDocument();
    expect(recordLinks()).toHaveLength(2);
    // The cancelled row says so instead of its old draft/posted status.
    // Phone meta and desktop status column each carry it.
    expect(screen.getAllByText('Cancelled')).toHaveLength(2);
    expect(screen.queryByText('draft')).toBeNull();
  });

  it('pages with the URL, and clamps a page that is out of range', async () => {
    vi.mocked(api.getInvoices).mockResolvedValue(
      Array.from({ length: 12 }, (_, i) =>
        invoice(i + 1, { tax_point_date: '2026-11-28' }),
      ),
    );
    const router = mount('/documents?page=99');

    expect(
      await screen.findByText('Showing 11–12 of 12 documents'),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(
        new URLSearchParams(router.state.location.search).get('page'),
      ).toBe('2'),
    );
    expect(recordLinks()).toHaveLength(2);

    await userEvent.click(screen.getByRole('button', { name: '‹ Prev' }));
    expect(
      await screen.findByText('Showing 1–10 of 12 documents'),
    ).toBeInTheDocument();
    expect(new URLSearchParams(router.state.location.search).has('page')).toBe(
      false,
    );
  });

  it('returns to page 1 when a restriction changes', async () => {
    vi.mocked(api.getInvoices).mockResolvedValue(
      Array.from({ length: 12 }, (_, i) => invoice(i + 1)),
    );
    const router = mount('/documents?page=2');

    await screen.findByText('Showing 11–12 of 12 documents');
    await userEvent.click(screen.getByRole('radio', { name: 'Sales' }));
    await waitFor(() =>
      expect(
        new URLSearchParams(router.state.location.search).has('page'),
      ).toBe(false),
    );
    expect(
      await screen.findByText('Showing 1–10 of 12 documents'),
    ).toBeInTheDocument();
  });

  it('keeps a deep page from a reload (no reset on the first render)', async () => {
    vi.mocked(api.getInvoices).mockResolvedValue(
      Array.from({ length: 12 }, (_, i) => invoice(i + 1)),
    );
    const router = mount('/documents?page=2');
    await screen.findByText('Showing 11–12 of 12 documents');
    expect(new URLSearchParams(router.state.location.search).get('page')).toBe(
      '2',
    );
  });

  it('totals acquisitions and sales separately, one figure per currency', async () => {
    vi.mocked(api.getExpenses).mockResolvedValue([
      expense(1, { gross_amount: 24800 }),
      expense(2, { gross_amount: 4000, currency: 'USD' }),
      expense(3, { gross_amount: 9999, effective_gross_amount: 5000 }),
    ]);
    vi.mocked(api.getInvoices).mockResolvedValue([
      invoice(4, { gross_amount: 372000 }),
    ]);
    mount();

    expect(await screen.findByText('298.00 € · 40.00 USD')).toBeInTheDocument();
    expect(screen.getAllByText('3720.00 €').length).toBeGreaterThan(0);
    expect(
      screen.getByText(
        'Totals for all matching documents across pages, including unposted items when shown.',
      ),
    ).toBeInTheDocument();
  });

  it('maps sources from the archive join for purchases and the invoice for sales', async () => {
    vi.mocked(api.getExpenses).mockResolvedValue([expense(1), expense(2)]);
    vi.mocked(api.getInvoices).mockResolvedValue([
      invoice(3, { document_id: 40, current_document_id: 88 }),
    ]);
    vi.mocked(api.getDocuments).mockResolvedValue([archiveRow(77, 1)]);
    mount();

    const previews = await screen.findAllByRole('button', {
      name: /^Open document preview/,
    });
    expect(previews).toHaveLength(2);
    expect(previews[0].querySelector('img')).toHaveClass('h-11', 'w-11');
    // Preview is a separate control from the row's detail link.
    expect(screen.getByRole('link', { name: /E-1/ })).toHaveAttribute(
      'href',
      '/books/expenses/1',
    );
    expect(screen.getByText('No source')).toBeInTheDocument();
  });

  it('never claims a missing source while the archive is unavailable', async () => {
    vi.mocked(api.getExpenses).mockResolvedValue([expense(1)]);
    vi.mocked(api.getInvoices).mockResolvedValue([
      invoice(2, { document_id: 40 }),
    ]);
    vi.mocked(api.getDocuments).mockRejectedValue(new Error('archive down'));
    mount();

    expect(
      await screen.findByText(
        'Source documents are unavailable — the archive could not be loaded.',
      ),
    ).toBeInTheDocument();
    expect(screen.getAllByText('Unknown')).toHaveLength(1);
    expect(screen.queryByText('No source')).toBeNull();
    // A sale's own document id does not depend on the archive.
    expect(
      await screen.findByRole('button', { name: /^Open document preview/ }),
    ).toBeInTheDocument();
  });

  it('says it is checking sources while the archive is still loading', async () => {
    vi.mocked(api.getExpenses).mockResolvedValue([expense(1)]);
    vi.mocked(api.getDocuments).mockReturnValue(
      new Promise<api.DocumentArchiveRow[]>(() => undefined),
    );
    mount();

    expect(await screen.findByText('Checking…')).toBeInTheDocument();
    expect(screen.queryByText('No source')).toBeNull();
  });

  it('gives an unresolved counterparty a stable identity, never an invented name', async () => {
    vi.mocked(api.getExpenses).mockResolvedValue([
      expense(1, { supplier_id: 42 }),
    ]);
    mount();

    expect(await screen.findByText('Supplier #42')).toBeInTheDocument();
    expect(screen.queryByText('No supplier')).toBeNull();
  });

  it('shows the rows of a loaded source while the other source failed', async () => {
    vi.mocked(api.getExpenses).mockRejectedValue(new Error('expenses down'));
    vi.mocked(api.getInvoices).mockResolvedValue([invoice(3)]);
    mount();

    expect(await screen.findByText('expenses down')).toBeInTheDocument();
    expect(recordLinks()).toHaveLength(1);
    expect(screen.queryByText('No documents yet')).toBeNull();
    expect(screen.queryByText(/0 documents/)).toBeNull();
  });

  it('filters by date range from the URL', async () => {
    vi.mocked(api.getInvoices).mockResolvedValue([
      invoice(1, { tax_point_date: '2026-11-02' }),
      invoice(2, { tax_point_date: '2026-11-28' }),
    ]);
    mount('/documents?from=2026-11-20');
    expect(
      await screen.findByText('Showing 1–1 of 1 documents'),
    ).toBeInTheDocument();
    expect(recordLinks().map((a) => a.getAttribute('href'))).toEqual([
      '/books/invoices/2',
    ]);
  });

  it('resets the restrictions from the register', async () => {
    vi.mocked(api.getInvoices).mockResolvedValue([
      invoice(1, { status: 'draft' }),
    ]);
    const router = mount('/documents?type=sales&q=INV&status=draft');
    await screen.findByText('Showing 1–1 of 1 documents');
    await userEvent.click(screen.getByRole('button', { name: 'Reset' }));
    await waitFor(() => expect(router.state.location.search).toBe(''));
    expect(
      await screen.findByText('Showing 1–1 of 1 documents'),
    ).toBeInTheDocument();
  });

  it('offers the guarded create sheets and the adjacent surfaces', async () => {
    mount();
    await screen.findByRole('heading', { name: 'Documents' });
    expect(screen.getByRole('button', { name: 'Upload' })).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'New expense' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'New invoice' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Review queue' })).toHaveAttribute(
      'href',
      '/inbox',
    );
    expect(
      screen.getByRole('link', { name: 'Source archive' }),
    ).toHaveAttribute('href', '/books?seg=documents');
    expect(screen.getByRole('link', { name: 'Credit notes' })).toHaveAttribute(
      'href',
      '/books?seg=credit-notes',
    );
  });

  it('keeps an earlier filter+page intact when Back returns to it', async () => {
    vi.mocked(api.getInvoices).mockResolvedValue(
      Array.from({ length: 12 }, (_, i) => invoice(i + 1)),
    );
    const router = mount('/documents?type=sales');

    await screen.findByText('Showing 1–10 of 12 documents');
    await userEvent.click(screen.getByRole('button', { name: 'Next ›' }));
    await screen.findByText('Showing 11–12 of 12 documents');

    // A different filter, on another page (a new entry).
    await act(async () => {
      await router.navigate('/documents?type=sales&q=INV&page=2');
    });
    await screen.findByText('Showing 11–12 of 12 documents');

    // POP back to the previous filter+page entry: its page is the browser's
    // answer and must not be rewritten by a filter-change reset.
    await act(async () => {
      await router.navigate(-1);
    });
    expect(
      await screen.findByText('Showing 11–12 of 12 documents'),
    ).toBeInTheDocument();
    expect(new URLSearchParams(router.state.location.search).get('page')).toBe(
      '2',
    );
  });

  it('does not clamp a deep page while counterparty names are loading', async () => {
    vi.mocked(api.getInvoices).mockResolvedValue(
      Array.from({ length: 12 }, (_, i) => invoice(i + 1)),
    );
    vi.mocked(api.getEntities).mockReturnValue(
      new Promise<api.Entity[]>(() => undefined),
    );
    const router = mount('/documents?q=acme&page=2');

    // Rows are here, names are not: the search cannot be answered yet.
    expect(
      await screen.findByText('Searching by counterparty name…'),
    ).toBeInTheDocument();
    expect(new URLSearchParams(router.state.location.search).get('page')).toBe(
      '2',
    );
    expect(screen.queryByText('0 documents')).toBeNull();
    expect(screen.queryByText('No documents match')).toBeNull();
  });

  it('does not prove an empty search result when names failed to load', async () => {
    vi.mocked(api.getInvoices).mockResolvedValue([invoice(1)]);
    vi.mocked(api.getEntities).mockRejectedValue(new Error('names down'));
    const router = mount('/documents?q=acme&page=2');

    expect(
      await screen.findByText(
        'Counterparty names could not be loaded — rows show ids instead.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText('0 documents')).toBeNull();
    expect(screen.queryByText('No documents match')).toBeNull();
    expect(new URLSearchParams(router.state.location.search).get('page')).toBe(
      '2',
    );
  });

  it('keeps a reversed date range visible and explains why it is not applied', async () => {
    vi.mocked(api.getInvoices).mockResolvedValue([invoice(1)]);
    mount('/documents?from=2026-12-01&to=2026-11-01');

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'From is after To — the date range is not applied.',
    );
    expect(screen.getByLabelText('From')).toHaveValue('2026-12-01');
    expect(screen.getByLabelText('To')).toHaveValue('2026-11-01');
    // Not silently dropped from the list either: no restriction was applied.
    await waitFor(() => expect(recordLinks()).toHaveLength(1));
  });

  it('shows reconciliation on the row itself, not only in the desktop column', async () => {
    vi.mocked(api.getInvoices).mockResolvedValue([
      invoice(1, { reconciled: true }),
    ]);
    mount();

    const link = await screen.findByRole('link', { name: /INV-1/ });
    expect(
      within(link).getByRole('img', {
        name: 'Reconciled with a bank transaction',
      }),
    ).toBeInTheDocument();
  });

  it('shows an honest empty register and a filtered-empty message', async () => {
    mount();
    expect(await screen.findByText('No documents yet')).toBeInTheDocument();
    expect(screen.queryByText('No documents match')).toBeNull();
  });
});
