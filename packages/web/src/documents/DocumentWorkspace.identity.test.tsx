import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { RouterProvider, createMemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../api', async (io) => ({
  ...(await io<typeof import('../api')>()),
  getExpense: vi.fn(),
  getExpenses: vi.fn(),
  getEntities: vi.fn(),
  getDocuments: vi.fn(),
  listApprovals: vi.fn(),
  getCategories: vi.fn(),
  fetchDocumentFile: vi.fn(),
  fetchDocumentPreviewBlob: vi.fn(),
  openSignedDocument: vi.fn(),
}));

import * as api from '../api';
import { ResultLogProvider } from '../lib/resultLog';
import { UnsavedChangesProvider } from '../lib/unsavedChanges';
import { ExpenseScreen } from '../books/ExpenseScreen';

const DETAIL = (id: number, documentId: number | null): api.ExpenseDetail =>
  ({
    id,
    supplier_id: 7,
    category: 'rent',
    gross_amount: 65000,
    vat_amount: 11721,
    currency: 'EUR',
    tax_point_date: '2026-06-25',
    supplier_invoice_number: `A-${id}`,
    status: 'posted',
    ai_confidence: null,
    claimant_id: null,
    document_id: documentId,
    reconciled: false,
    created_at: 1750000000,
  }) as api.ExpenseDetail;

function mount(id: number) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const router = createMemoryRouter(
    [{ path: '/books/expenses/:id', element: <ExpenseScreen /> }],
    { initialEntries: [`/books/expenses/${id}`] },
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

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(api.getEntities).mockResolvedValue([
    {
      id: 7,
      role: 'supplier',
      country: 'EE',
      name: 'AS Merko Ehitus',
      goods_vs_services: null,
      tax_status: null,
    },
  ]);
  vi.mocked(api.getExpenses).mockResolvedValue([]);
  vi.mocked(api.getDocuments).mockResolvedValue([]);
  vi.mocked(api.listApprovals).mockResolvedValue([]);
  vi.mocked(api.getCategories).mockResolvedValue([]);
  // The source file never settles: the pane stays on its loading message and
  // no pdf.js work is needed for this navigation test.
  vi.mocked(api.fetchDocumentFile).mockReturnValue(
    new Promise(() => undefined) as never,
  );
});

describe('DocumentWorkspace identity', () => {
  it('starts on Facts when the route moves to a document without a source', async () => {
    vi.mocked(api.getExpense).mockResolvedValueOnce(DETAIL(12, 90));
    const router = mount(12);

    // The first document HAS a source: switch the phone layout to Source.
    await userEvent.click(await screen.findByRole('radio', { name: 'Source' }));
    expect(await screen.findByLabelText('Source document')).toBeInTheDocument();

    // Same screen instance, next document: no attachment at all.
    vi.mocked(api.getExpense).mockResolvedValue(DETAIL(13, null));
    await act(async () => {
      await router.navigate('/books/expenses/13');
    });

    // Facts are shown (never an empty workspace), and no Source view is
    // offered for a document without evidence.
    expect(await screen.findByText('A-13')).toBeInTheDocument();
    expect(screen.getByText('Not matched')).toBeInTheDocument();
    expect(screen.queryByRole('radio', { name: 'Source' })).toBeNull();
    expect(screen.queryByLabelText('Source document')).toBeNull();
  });
});
