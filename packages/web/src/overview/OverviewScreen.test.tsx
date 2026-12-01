import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import { RouterProvider, createMemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  getNeedsTriageItems: vi.fn(),
  getPendingApprovals: vi.fn(),
  getExpenses: vi.fn(),
  getInvoices: vi.fn(),
  getEntities: vi.fn(),
  getOrganization: vi.fn(),
  listBankStatements: vi.fn(),
  getReportingPeriods: vi.fn(),
}));

import * as api from '../api';
import { OverviewScreen, recentDocuments } from './OverviewScreen';

const ORG: api.Organization = {
  id: 1,
  country: 'EE',
  base_currency: 'EUR',
  vat_registered: true,
  vat_registration_kind: 'ordinary',
  input_vat_entitlement: 'full',
  input_vat_deduction_permille: null,
  org_type: 'company',
  created_at: 1,
  name: 'Northstar OÜ',
  vat_registration_number: null,
  registry_code: null,
  iban: null,
};

const triage = (id: number): api.NeedsTriageItem => ({
  id,
  filename: `scan-${id}.pdf`,
  created_at: id,
  reason: 'Needs a decision',
  reason_type: 'unknown',
});

const approval = (id: number): api.Approval => ({
  id,
  object_type: 'expense',
  object_id: id,
  status: 'pending',
  requested_by: 'p',
  approved_by: null,
  rejected_reason: null,
  policy_reason: null,
  superseded_by: null,
  created_at: id,
  resolved_at: null,
});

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

function mount() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const router = createMemoryRouter(
    [{ path: '/overview', element: <OverviewScreen /> }],
    { initialEntries: ['/overview'] },
  );
  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

const card = (heading: string) =>
  screen
    .getByRole('heading', { name: heading })
    .closest('section') as HTMLElement;

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(api.getNeedsTriageItems).mockResolvedValue([]);
  vi.mocked(api.getPendingApprovals).mockResolvedValue([]);
  vi.mocked(api.getExpenses).mockResolvedValue([]);
  vi.mocked(api.getInvoices).mockResolvedValue([]);
  vi.mocked(api.getEntities).mockResolvedValue([]);
  vi.mocked(api.getOrganization).mockResolvedValue(ORG);
  vi.mocked(api.listBankStatements).mockResolvedValue([]);
  vi.mocked(api.getReportingPeriods).mockResolvedValue([]);
});

describe('OverviewScreen', () => {
  it('counts each queue on its own and links to the exact queue URLs', async () => {
    vi.mocked(api.getNeedsTriageItems).mockResolvedValue([
      triage(1),
      triage(2),
    ]);
    vi.mocked(api.getPendingApprovals).mockResolvedValue([
      approval(3),
      approval(4),
      approval(5),
    ]);
    mount();

    const triageLink = await screen.findByRole('link', {
      name: /Documents to triage/,
    });
    expect(triageLink).toHaveAttribute('href', '/inbox?seg=triage');
    expect(within(triageLink).getByText('2')).toBeInTheDocument();

    const approvalsLink = screen.getByRole('link', {
      name: /Pending approvals/,
    });
    expect(approvalsLink).toHaveAttribute('href', '/inbox?seg=approvals');
    expect(within(approvalsLink).getByText('3')).toBeInTheDocument();

    // Never one summed "task" count.
    expect(screen.queryByText('5')).toBeNull();
  });

  it('links draft counts to the existing status filters', async () => {
    vi.mocked(api.getExpenses).mockResolvedValue([
      expense(1, { status: 'draft' }),
      expense(2, { status: 'draft' }),
      expense(3, { status: 'posted' }),
      // Cancelled rows are not drafts (matches the Books draft filter).
      expense(4, { status: 'draft', cancelled: true }),
    ]);
    vi.mocked(api.getInvoices).mockResolvedValue([
      invoice(5, { status: 'draft' }),
      invoice(6, { status: 'posted' }),
    ]);
    mount();

    const draftExpenses = await screen.findByRole('link', {
      name: /Draft expenses/,
    });
    expect(draftExpenses).toHaveAttribute(
      'href',
      '/documents?type=acquisitions&status=draft',
    );
    expect(within(draftExpenses).getByText('2')).toBeInTheDocument();

    const draftInvoices = screen.getByRole('link', {
      name: /Draft sales invoices/,
    });
    expect(draftInvoices).toHaveAttribute(
      'href',
      '/documents?type=sales&status=draft',
    );
    expect(within(draftInvoices).getByText('1')).toBeInTheDocument();
  });

  it('states zero queues plainly instead of linking to empty work', async () => {
    mount();
    await waitFor(() =>
      expect(api.getPendingApprovals).toHaveBeenCalledTimes(1),
    );
    await screen.findByRole('heading', { name: 'Intake and approvals' });
    const attention = card('Intake and approvals');
    expect(
      within(attention).queryByRole('link', { name: /Documents to triage/ }),
    ).toBeNull();
    expect(
      within(attention).queryByRole('link', { name: /Pending approvals/ }),
    ).toBeNull();
    expect(within(attention).getAllByText('None')).toHaveLength(2);
  });

  it('shows a failed queue as failed while the other queue still counts', async () => {
    vi.mocked(api.getNeedsTriageItems).mockRejectedValue(new Error('boom'));
    vi.mocked(api.getPendingApprovals).mockResolvedValue([approval(9)]);
    mount();

    expect(
      await screen.findByText('Documents to triage could not be loaded.'),
    ).toBeInTheDocument();
    expect(screen.getByText('boom')).toBeInTheDocument();
    const attention = card('Intake and approvals');
    expect(
      within(attention).getByRole('button', {
        name: /Retry: Documents to triage/,
      }),
    ).toBeInTheDocument();
    // Not shown as zero / all-clear:
    expect(within(attention).queryByText('None')).toBeNull();
    // The independent approval read is not hidden by the failure:
    expect(
      within(attention).getByRole('link', { name: /Pending approvals/ }),
    ).toBeInTheDocument();
  });

  it('merges the latest five documents by date with kind-specific routes', async () => {
    const expenses = [
      // A credited expense shows its effective amount, not the original one.
      expense(101, { effective_gross_amount: 24000 }), // 27 Nov
      expense(102, {
        tax_point_date: '2026-11-29',
        supplier_id: null,
        status: 'draft',
      }),
      expense(103, {
        tax_point_date: '2026-12-01',
        currency: 'USD',
        gross_amount: 50000,
        status: 'pending',
      }),
      // Cancelled expenses are not documents to work on.
      expense(104, { tax_point_date: '2026-12-05', cancelled: true }),
    ];
    const invoices = [
      invoice(201), // 28 Nov
      invoice(202, { tax_point_date: '2026-11-27', customer_id: null }),
      invoice(203, { tax_point_date: '2026-11-20' }), // older than the cut
    ];
    const expensesBefore = expenses.map((e) => e.id);
    vi.mocked(api.getExpenses).mockResolvedValue(expenses);
    vi.mocked(api.getInvoices).mockResolvedValue(invoices);
    vi.mocked(api.getEntities).mockResolvedValue([
      {
        id: 7,
        role: 'supplier',
        country: 'EE',
        name: 'Baltic Office',
        goods_vs_services: null,
        tax_status: null,
      },
      {
        id: 9,
        role: 'customer',
        country: 'EE',
        name: 'Meridian Studio',
        goods_vs_services: null,
        tax_status: null,
      },
    ]);
    mount();

    const section = (
      await screen.findByRole('heading', {
        name: 'Recent documents',
      })
    ).closest('section') as HTMLElement;
    await within(section).findAllByRole('link', { name: /Baltic Office/ });
    const rows = within(section)
      .getAllByRole('link')
      .filter((a) =>
        /^\/books\/(expenses|invoices)\//.test(a.getAttribute('href') ?? ''),
      );
    expect(rows.map((a) => a.getAttribute('href'))).toEqual([
      '/books/expenses/103', // 1 Dec
      '/books/expenses/102', // 29 Nov
      '/books/invoices/201', // 28 Nov
      '/books/invoices/202', // 27 Nov, id 202 outranks expense 101
      '/books/expenses/101', // 27 Nov
    ]);
    expect(rows[0]).toHaveTextContent('Baltic Office');
    expect(rows[0]).toHaveTextContent('500.00 USD');
    expect(rows[1]).toHaveTextContent('No supplier');
    expect(rows[2]).toHaveTextContent('Meridian Studio');
    expect(rows[2]).toHaveTextContent('3720.00 €');
    expect(rows[3]).toHaveTextContent('No customer');
    expect(rows[4]).toHaveTextContent('240.00 €');
    expect(rows.map((a) => a.getAttribute('href'))).not.toContain(
      '/books/expenses/104',
    );
    // Kind is said, and the merged list is a copy — query data is not sorted.
    expect(rows[0]).toHaveTextContent('Expense');
    expect(rows[2]).toHaveTextContent('Invoice');
    expect(expenses.map((e) => e.id)).toEqual(expensesBefore);
  });

  it('does not claim there are no documents when a source failed', async () => {
    vi.mocked(api.getExpenses).mockResolvedValue([expense(101)]);
    vi.mocked(api.getInvoices).mockRejectedValue(new Error('invoices down'));
    mount();

    // The entity list did not resolve supplier 7: the row says so, and the
    // failed invoice read is still stated instead of an empty recent list.
    expect(await screen.findByText('Supplier #7')).toBeInTheDocument();
    expect(
      await screen.findByText('Invoices could not be loaded.'),
    ).toBeInTheDocument();
    expect(screen.queryByText('No documents yet')).toBeNull();
  });

  it('shows loading instead of zero while reads are still pending', async () => {
    vi.mocked(api.getExpenses).mockReturnValue(
      new Promise<api.Expense[]>(() => undefined),
    );
    mount();

    await screen.findByRole('heading', { name: 'Overview' });
    expect(
      document.querySelectorAll('[aria-busy="true"]').length,
    ).toBeGreaterThan(0);
    expect(screen.queryByText('No documents yet')).toBeNull();
  });

  it('reaches only existing working screens', async () => {
    mount();
    await screen.findByRole('heading', { name: 'Overview' });
    const nav = screen.getByRole('navigation', { name: 'Working areas' });
    expect(within(nav).getByRole('link', { name: /Bank/ })).toHaveAttribute(
      'href',
      '/bank',
    );
    expect(within(nav).getByRole('link', { name: /Reports/ })).toHaveAttribute(
      'href',
      '/reports',
    );
    expect(
      within(nav).getByRole('link', { name: /Counterparties/ }),
    ).toHaveAttribute('href', '/settings/entities');
    expect(
      within(nav).getByRole('link', { name: /Documents/ }),
    ).toHaveAttribute('href', '/documents');
    const banner = screen.getByRole('banner');
    expect(
      within(banner).getByRole('link', { name: 'Documents' }),
    ).toHaveAttribute('href', '/documents');
  });
});

describe('recentDocuments', () => {
  it('orders deterministically without mutating either input', () => {
    const expenses = [
      expense(1, { tax_point_date: '2026-11-27' }),
      expense(3, { tax_point_date: '2026-12-31', cancelled: true }),
    ];
    const invoices = [
      invoice(1, { tax_point_date: '2026-11-27' }),
      invoice(2, { tax_point_date: '2026-12-02' }),
    ];
    const out = recentDocuments(expenses, invoices);
    expect(out.map((d) => d.key)).toEqual([
      'invoice-2',
      'expense-1', // same date and id: kind breaks the tie
      'invoice-1',
    ]);
    expect(expenses).toHaveLength(2);
    expect(invoices.map((i) => i.id)).toEqual([1, 2]);
  });
});
