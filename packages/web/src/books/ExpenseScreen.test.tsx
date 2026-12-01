import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { booksKeys } from '../queries/books';
import { AppToaster } from '../ui/toast';
import { ExpenseScreen } from './ExpenseScreen';

vi.mock('../api', async (io) => ({
  ...(await io<typeof import('../api')>()),
  getExpense: vi.fn(),
  getExpenses: vi.fn(),
  getEntities: vi.fn(),
  getDocuments: vi.fn(),
  listApprovals: vi.fn(),
  postExpense: vi.fn(),
  deleteExpense: vi.fn(),
  // CorrectSheet (mounted for posted expenses from Task 6 on) reads these:
  getCategories: vi.fn(),
  correctExpense: vi.fn(),
}));
import {
  correctExpense,
  deleteExpense,
  getCategories,
  getDocuments,
  getEntities,
  getExpense,
  getExpenses,
  listApprovals,
  postExpense,
} from '../api';
import { UnsavedChangesProvider } from '../lib/unsavedChanges';
import { RESULT_LOG_KEY, ResultLogProvider } from '../lib/resultLog';
import { setToken } from '../auth';

const DETAIL = {
  id: 12,
  document_id: 9,
  supplier_id: 3,
  category: 'rent',
  gross_amount: 65000,
  vat_amount: 11721,
  currency: 'EUR',
  tax_point_date: '2026-06-25',
  status: 'posted',
  supplier_invoice_number: 'A-183',
  ai_confidence: 0.96,
  claimant_id: null,
  created_at: 1750830000,
};

function mountAt(
  detail: Partial<typeof DETAIL> = {},
  listStatus = 'posted',
  rejections: unknown[] = [],
  listExtra: { cancelled?: boolean; effective_gross_amount?: number } = {},
) {
  vi.mocked(getExpense).mockResolvedValue({ ...DETAIL, ...detail } as never);
  vi.mocked(getExpenses).mockResolvedValue([
    {
      id: 12,
      supplier_id: 3,
      category: 'rent',
      gross_amount: 65000,
      vat_amount: 11721,
      currency: 'EUR',
      tax_point_date: '2026-06-25',
      status: listStatus,
      reconciled: true,
      ...listExtra,
    },
  ] as never);
  vi.mocked(getEntities).mockResolvedValue([
    {
      id: 3,
      role: 'supplier',
      country: 'EE',
      name: 'AS Merko Ehitus',
      goods_vs_services: null,
      tax_status: null,
    },
  ] as never);
  vi.mocked(getDocuments).mockResolvedValue([
    { id: 9, expense_id: 12, filename: 'arve-183.pdf' },
  ] as never);
  // MUST be mocked BEFORE render — the rejection query fires on mount.
  vi.mocked(listApprovals).mockResolvedValue(rejections as never);
  vi.mocked(getCategories).mockResolvedValue([] as never);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const utils = render(
    <QueryClientProvider client={qc}>
      <UnsavedChangesProvider onUnauthorized={() => undefined}>
        <ResultLogProvider>
          <MemoryRouter initialEntries={['/books/expenses/12']}>
            <AppToaster />
            <Routes>
              <Route path="/books/expenses/:id" element={<ExpenseScreen />} />
              <Route path="/documents" element={<div>DOCUMENTS LIST</div>} />
            </Routes>
          </MemoryRouter>
        </ResultLogProvider>
      </UnsavedChangesProvider>
    </QueryClientProvider>,
  );
  return { ...utils, qc };
}

describe('ExpenseScreen', () => {
  it('renders hero, facts with implied VAT rate, navigable document row and bank STATUS (no link)', async () => {
    mountAt();
    expect(
      await screen.findByText('AS Merko Ehitus · rent'),
    ).toBeInTheDocument();
    expect(screen.getByText('−650.00 €')).toBeInTheDocument();
    // The recorded VAT amount only — no rate inferred from gross/vat
    // (ADR-0044: a rate is a country-plugin decision, not a browser one).
    expect(screen.getByText('117.21 €')).toBeInTheDocument();
    expect(screen.queryByText(/22%/)).toBeNull();
    expect(screen.getByText('25.06.2026')).toBeInTheDocument();
    expect(screen.getByText('A-183')).toBeInTheDocument();
    // Document row is a REAL route (fixes the #expense-N dead-end class):
    expect(screen.getByRole('link', { name: /arve-183\.pdf/ })).toHaveAttribute(
      'href',
      '/books/documents/9',
    );
    // Bank is a status, not a navigation (no endpoint maps expense→tx):
    expect(screen.getByText('Reconciled')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Reconciled/ })).toBeNull();
    // Posted state: read-only ADR-0009 hint, no Delete.
    expect(
      screen.getByText(/change it with a correction/i),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Delete/ })).toBeNull();
  });

  it('drafts show the rejection reason and Submit for posting with a humanized HELD receipt', async () => {
    vi.mocked(postExpense).mockResolvedValue({
      expense: { id: 12, status: 'pending' },
      policy: {
        action: 'hold-for-approval',
        reason: 'Voucher amount 65000 exceeds ceiling 5000',
      },
    } as never);
    mountAt({ status: 'draft' }, 'draft', [
      {
        id: 4,
        object_type: 'expense',
        object_id: 12,
        status: 'rejected',
        requested_by: 'system',
        approved_by: null,
        rejected_reason: 'Wrong supplier picked',
        policy_reason: null,
        superseded_by: null,
        created_at: 1750000000,
        resolved_at: 1750900000,
      },
    ]);
    expect(
      await screen.findByText(/Wrong supplier picked/),
    ).toBeInTheDocument();
    await userEvent.click(
      screen.getByRole('button', { name: 'Submit for posting' }),
    );
    await waitFor(() => expect(postExpense).toHaveBeenCalledWith(12));
    expect(
      await screen.findByText(
        /Held for approval — 650\.00 € above the 50\.00 € auto-post limit/,
      ),
    ).toBeInTheDocument();
  });

  it('Delete draft goes plan→confirm→receipt and navigates back to the list', async () => {
    vi.mocked(deleteExpense).mockResolvedValue({ id: 12 } as never);
    mountAt({ status: 'draft' }, 'draft');
    await userEvent.click(
      await screen.findByRole('button', { name: 'Delete draft…' }),
    );
    // Nothing deleted yet — ConfirmDialog first:
    expect(deleteExpense).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(deleteExpense).toHaveBeenCalledWith(12));
    expect(await screen.findByText('DOCUMENTS LIST')).toBeInTheDocument();
  });

  it('a corrected (reversed) expense explains it can be corrected only once and shows the corrected marker', async () => {
    mountAt({ status: 'reversed' }, 'reversed');
    expect(await screen.findByText('corrected')).toBeInTheDocument();
    expect(
      screen.getByText(
        /Already corrected — a posted expense can be corrected only once/,
      ),
    ).toBeInTheDocument();
  });

  it('posted expenses offer Correct… which opens the sheet', async () => {
    mountAt();
    await userEvent.click(
      await screen.findByRole('button', { name: 'Correct…' }),
    );
    expect(
      await screen.findByRole('button', { name: /Post correction/ }),
    ).toBeInTheDocument();
  });

  it('CorrectSheet resets across open/close/reopen', async () => {
    mountAt();
    fireEvent.click(await screen.findByRole('button', { name: 'Correct…' }));
    const reason = await screen.findByPlaceholderText('Why this correction…');
    fireEvent.change(reason, { target: { value: 'wrong VAT rate' } });
    expect(reason).toHaveValue('wrong VAT rate');
    fireEvent.keyDown(document, { key: 'Escape' });
    // Dirty: the guard asks first (issue #250) — discard it.
    fireEvent.click(await screen.findByRole('button', { name: 'Discard' }));
    await waitFor(() =>
      expect(screen.queryByPlaceholderText('Why this correction…')).toBeNull(),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Correct…' }));
    expect(
      await screen.findByPlaceholderText('Why this correction…'),
    ).toHaveValue('');
  });

  it('a successful correction keeps the sheet mounted through the posted→reversed status flip (no unmount-while-open), then closes normally', async () => {
    const { qc } = mountAt();
    await screen.findByText('AS Merko Ehitus · rent');

    fireEvent.click(await screen.findByRole('button', { name: 'Correct…' }));
    fireEvent.change(
      await screen.findByPlaceholderText('Why this correction…'),
      { target: { value: 'wrong VAT rate' } },
    );
    vi.mocked(correctExpense).mockResolvedValue({ outcome: 'ok' } as never);

    // Mount is NOT gated on `detail.status` any more (that gate stays on the
    // TRIGGER only) — the refetch below flips status posted→reversed while
    // the sheet is still open, driven directly through the cache the same
    // way the real invalidateBooks(qc) refetch inside CorrectSheet's own
    // submit() would. Nobody has asked the sheet to close at this point.
    vi.mocked(getExpense).mockResolvedValue({
      ...DETAIL,
      status: 'reversed',
    } as never);
    await act(async () => {
      await qc.invalidateQueries({ queryKey: booksKeys.expense(12) });
    });

    // The TRIGGER is gone (gated on status) — but the sheet itself, still
    // logically open, must not have been unmounted alongside it. The
    // pre-fix `{detail.status === 'posted' && <CorrectSheet ...>}` shape
    // would have yanked the whole (still-open) sheet out of the tree here.
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Correct…' })).toBeNull(),
    );
    expect(
      screen.getByPlaceholderText('Why this correction…'),
    ).toBeInTheDocument();

    // Now drive the sheet's own successful submit — it must still close
    // normally afterward (invalidate-before-toast ordering untouched).
    fireEvent.click(screen.getByRole('button', { name: /Post correction/ }));
    await waitFor(() =>
      expect(correctExpense).toHaveBeenCalledWith(12, {
        kind: 'financial',
        reason: 'wrong VAT rate',
        patch: { gross_amount: 65000, vat_amount: 11721, category: 'rent' },
      }),
    );
    await waitFor(() =>
      expect(screen.queryByPlaceholderText('Why this correction…')).toBeNull(),
    );
  });

  it('shows cancelled and effective gross after a full credit without offering another correction', async () => {
    mountAt({}, 'posted', [], { cancelled: true, effective_gross_amount: 0 });
    expect(await screen.findByText('Cancelled')).toBeInTheDocument();
    expect(screen.getByText('Original gross')).toBeInTheDocument();
    expect(screen.getByText('After credit notes')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Correct…' })).toBeNull();
    expect(screen.getByText('117.21 €')).toBeInTheDocument();
  });

  it('auto-post success renders the POSTED toast (a posted-rendered-as-held regression must fail this)', async () => {
    vi.mocked(postExpense).mockResolvedValue({
      expense: { id: 12, status: 'posted' },
      policy: { action: 'auto-post' },
    } as never);
    mountAt({ status: 'draft' }, 'draft');
    await userEvent.click(
      await screen.findByRole('button', { name: 'Submit for posting' }),
    );
    await waitFor(() => expect(postExpense).toHaveBeenCalledWith(12));
    // U+2212 minus sign (matches the sibling money surfaces), not ASCII '-'.
    expect(await screen.findByText('Posted · −650.00 €')).toBeInTheDocument();
    expect(screen.queryByText(/Held for approval/)).toBeNull();
  });

  it('states a non-EUR expense in its own currency on hero, VAT fact and posting toast (no conversion)', async () => {
    vi.mocked(postExpense).mockResolvedValue({
      expense: { id: 12, status: 'posted' },
      policy: { action: 'auto-post' },
    } as never);
    mountAt({ status: 'draft', currency: 'USD' }, 'draft');
    expect(await screen.findByText('−650.00 USD')).toBeInTheDocument();
    expect(screen.getByText('117.21 USD')).toBeInTheDocument();
    await userEvent.click(
      await screen.findByRole('button', { name: 'Submit for posting' }),
    );
    expect(await screen.findByText('Posted · −650.00 USD')).toBeInTheDocument();
  });

  it('Bank fact shows "—" while the bank list query is still loading — never a false "Not matched"', async () => {
    vi.mocked(getExpense).mockResolvedValue(DETAIL as never);
    // Never resolves — pins listQ in the pending state for the assertion.
    vi.mocked(getExpenses).mockReturnValue(new Promise(() => {}) as never);
    vi.mocked(getEntities).mockResolvedValue([
      {
        id: 3,
        role: 'supplier',
        country: 'EE',
        name: 'AS Merko Ehitus',
        goods_vs_services: null,
        tax_status: null,
      },
    ] as never);
    vi.mocked(getDocuments).mockResolvedValue([
      { id: 9, expense_id: 12, filename: 'arve-183.pdf' },
    ] as never);
    vi.mocked(listApprovals).mockResolvedValue([] as never);
    vi.mocked(getCategories).mockResolvedValue([] as never);
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={qc}>
        <UnsavedChangesProvider onUnauthorized={() => undefined}>
          <MemoryRouter initialEntries={['/books/expenses/12']}>
            <Routes>
              <Route path="/books/expenses/:id" element={<ExpenseScreen />} />
            </Routes>
          </MemoryRouter>
        </UnsavedChangesProvider>
      </QueryClientProvider>,
    );
    expect(await screen.findByText('A-183')).toBeInTheDocument();
    expect(screen.getByText('—')).toBeInTheDocument();
    expect(screen.queryByText('Not matched')).toBeNull();
    expect(screen.queryByText('🏦 Reconciled')).toBeNull();
  });

  it('detail fetch failure renders a retryable LoadError, not skeletons forever', async () => {
    vi.mocked(getExpense).mockRejectedValue(new Error('nope'));
    vi.mocked(getExpenses).mockResolvedValue([] as never);
    vi.mocked(getEntities).mockResolvedValue([] as never);
    vi.mocked(getDocuments).mockResolvedValue([] as never);
    vi.mocked(listApprovals).mockResolvedValue([] as never);
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={qc}>
        <UnsavedChangesProvider onUnauthorized={() => undefined}>
          <MemoryRouter initialEntries={['/books/expenses/12']}>
            <Routes>
              <Route path="/books/expenses/:id" element={<ExpenseScreen />} />
            </Routes>
          </MemoryRouter>
        </UnsavedChangesProvider>
      </QueryClientProvider>,
    );
    await waitFor(() => expect(screen.getByText('nope')).toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });

  describe('durable receipts (issue #259)', () => {
    const stored = (): {
      entries: { outcome: string; tone: string; links: { to: string }[] }[];
    } => JSON.parse(sessionStorage.getItem(RESULT_LOG_KEY) ?? '{"entries":[]}');
    beforeEach(() => {
      sessionStorage.clear();
      setToken('t');
    });

    it('a held post is recorded as waiting for approval, linking the expense (its card leads to the exact approval)', async () => {
      vi.mocked(postExpense).mockResolvedValue({
        expense: { id: 12, status: 'pending' },
        policy: {
          action: 'hold-for-approval',
          reason: 'Voucher amount 65000 exceeds ceiling 5000',
        },
      } as never);
      mountAt({ status: 'draft' }, 'draft');
      await userEvent.click(
        await screen.findByRole('button', { name: 'Submit for posting' }),
      );
      await waitFor(() => expect(stored().entries).toHaveLength(1));
      const [rec] = stored().entries;
      expect(rec.tone).toBe('pending');
      expect(rec.outcome).toMatch(
        /^Held for approval — .*Not posted until approved\.$/,
      );
      expect(rec.links.map((l) => l.to)).toEqual(['/books/expenses/12']);
    });

    it('an unconfirmed post is recorded as such; the retry supersedes it', async () => {
      vi.mocked(postExpense)
        .mockRejectedValueOnce(new Error('503 Service Unavailable'))
        .mockResolvedValueOnce({
          expense: { id: 12, status: 'posted' },
          policy: { action: 'auto-post', reason: 'ok' },
        } as never);
      mountAt({ status: 'draft' }, 'draft');
      const submit = await screen.findByRole('button', {
        name: 'Submit for posting',
      });
      await userEvent.click(submit);
      await waitFor(() => expect(stored().entries[0]?.tone).toBe('error'));
      expect(stored().entries[0].outcome).toMatch(
        /Submitting for posting was not confirmed \(503 Service Unavailable\)/,
      );
      await userEvent.click(
        screen.getByRole('button', { name: 'Submit for posting' }),
      );
      await waitFor(() => expect(stored().entries[0]?.tone).toBe('ok'));
      expect(stored().entries).toHaveLength(1);
      expect(stored().entries[0].outcome).toMatch(/^Posted · /);
    });
  });
});
