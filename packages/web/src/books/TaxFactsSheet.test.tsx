import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TaxFactsSheet } from './TaxFactsSheet';
import { UnsavedChangesProvider } from '../lib/unsavedChanges';
import { updateExpenseDraft, type ExpenseDetail } from '../api';
vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  updateExpenseDraft: vi.fn(),
}));
const DETAIL: ExpenseDetail = {
  id: 2,
  document_id: null,
  supplier_id: 3,
  category: 'software',
  gross_amount: 10000,
  vat_amount: 0,
  currency: 'EUR',
  tax_point_date: '2026-11-20',
  status: 'draft',
  supplier_invoice_number: null,
  ai_confidence: null,
  claimant_id: null,
  created_at: 0,
};
function mount(patch: Partial<ExpenseDetail> = {}) {
  const onOpenChange = vi.fn();
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <UnsavedChangesProvider onUnauthorized={() => undefined}>
        <MemoryRouter>
          <TaxFactsSheet
            detail={{ ...DETAIL, ...patch }}
            open
            onOpenChange={onOpenChange}
          />
        </MemoryRouter>
      </UnsavedChangesProvider>
    </QueryClientProvider>,
  );
  return { onOpenChange, qc };
}
const select = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const save = () =>
  fireEvent.click(screen.getByRole('button', { name: 'Save tax facts' }));
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(updateExpenseDraft).mockResolvedValue(DETAIL);
});
afterEach(cleanup);
describe('recorded expense tax facts', () => {
  it('starts unknown and closes cleanly when untouched', () => {
    const { onOpenChange } = mount();
    expect(screen.getByLabelText('Recipient status')).toHaveValue('');
    expect(
      screen.getByLabelText('Purchase is for business purposes'),
    ).toHaveValue('');
    expect(
      screen.getByRole('button', { name: 'Save tax facts' }),
    ).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(updateExpenseDraft).not.toHaveBeenCalled();
  });
  it('preserves unrepresented evidence and distinguishes false from unrecorded', async () => {
    const evidence = [
      {
        fact: 'ticket',
        reference: 'source-page-2',
        source: 'document' as const,
      },
    ];
    const { onOpenChange, qc } = mount({
      eu_vat_facts: {
        route: [{ from: 'EE', to: 'FI' }],
        evidence,
        businessPurpose: true,
        buyerEvidence: true,
      },
    });
    const invalidate = vi.spyOn(qc, 'invalidateQueries');
    select('Purchase is for business purposes', 'no');
    select('Evidence identifies this business as the buyer', '');
    select('Recipient status', 'taxable_business');
    save();
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(updateExpenseDraft).toHaveBeenCalledWith(2, {
      eu_vat_facts: {
        route: [{ from: 'EE', to: 'FI' }],
        evidence,
        businessPurpose: false,
        recipientStatus: 'taxable_business',
      },
    });
    expect(invalidate).toHaveBeenCalled();
  });
  it('keeps entered facts on failed save and retries the same values', async () => {
    vi.mocked(updateExpenseDraft).mockRejectedValueOnce(
      new Error('Save unavailable'),
    );
    const { onOpenChange } = mount();
    select('Recipient status', 'taxable_business');
    select('Supplier establishment country', 'de');
    save();
    await screen.findByText('Save unavailable');
    expect(screen.getByLabelText('Supplier establishment country')).toHaveValue(
      'DE',
    );
    expect(onOpenChange).not.toHaveBeenCalled();
    save();
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(vi.mocked(updateExpenseDraft).mock.calls[0]).toEqual(
      vi.mocked(updateExpenseDraft).mock.calls[1],
    );
  });
  it('requires an explicit valid country and can clear an existing country', async () => {
    mount({ eu_vat_facts: { receivingEstablishmentCountry: 'EE' } });
    select('Receiving establishment country', 'E');
    expect(
      screen.getByRole('button', { name: 'Save tax facts' }),
    ).toBeDisabled();
    select('Receiving establishment country', '');
    save();
    await waitFor(() =>
      expect(updateExpenseDraft).toHaveBeenCalledWith(2, { eu_vat_facts: {} }),
    );
  });
  it('allows pending fact correction with its approval consequence stated', () => {
    mount({ status: 'pending' });
    expect(screen.getByText(/returns this expense to draft/)).toBeVisible();
    select('Supply type', 'services');
    expect(
      screen.getByRole('button', { name: 'Save tax facts' }),
    ).toBeEnabled();
  });
  it('cannot save facts once the expense is posted', () => {
    mount({ status: 'posted' });
    expect(screen.getByLabelText('Supply type')).toBeDisabled();
    expect(
      screen.getByRole('button', { name: 'Save tax facts' }),
    ).toBeDisabled();
    save();
    expect(updateExpenseDraft).not.toHaveBeenCalled();
  });
});
