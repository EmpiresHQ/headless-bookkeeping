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
  it('records hire facts requested by the preview without calculating a tax treatment', async () => {
    mount({ eu_vat_facts: { supplyType: 'services' } });
    fireEvent.click(screen.getByText('Special service facts'));
    select('Hire duration (days)', '7');
    select('Vehicle kind', 'other');
    save();
    await waitFor(() =>
      expect(updateExpenseDraft).toHaveBeenCalledWith(2, {
        eu_vat_facts: {
          supplyType: 'services',
          hireDays: 7,
          vehicleKind: 'other',
        },
      }),
    );
  });
  it('opens the special facts when hire duration is the only recorded observation', () => {
    mount({ eu_vat_facts: { hireDays: 7 } });
    expect(screen.getByLabelText('Hire duration (days)')).toBeVisible();
  });
  it('rejects invalid hire duration and clears it without inventing a value', async () => {
    mount({ eu_vat_facts: { hireDays: 7, vehicleKind: 'other' } });
    for (const value of ['0', '-1', '1.5', '9'.repeat(400)]) {
      select('Hire duration (days)', value);
      expect(
        screen.getByRole('button', { name: 'Save tax facts' }),
      ).toBeDisabled();
    }
    select('Hire duration (days)', '');
    save();
    await waitFor(() =>
      expect(updateExpenseDraft).toHaveBeenCalledWith(2, {
        eu_vat_facts: { vehicleKind: 'other' },
      }),
    );
  });
  it('records onboard and attendance facts without inferring unknown confirmations', async () => {
    mount();
    fireEvent.click(screen.getByText('Special service facts'));
    select('Onboard catering', 'yes');
    select('Intra-community passenger section', 'no');
    select('Departure country', 'fi');
    select('Attendance', 'virtual');
    save();
    await waitFor(() =>
      expect(updateExpenseDraft).toHaveBeenCalledWith(2, {
        eu_vat_facts: {
          onboard: true,
          onboardIntraCommunity: false,
          departureCountry: 'FI',
          attendance: 'virtual',
        },
      }),
    );
  });
  it('preserves valid recorded scientific-notation distances during an unrelated edit', async () => {
    const route = [{ from: 'EE', to: 'FI', distanceKm: 1e-7 }];
    const transportDistanceByCountry = [{ country: 'EE', distanceKm: 1e21 }];
    mount({ eu_vat_facts: { route, transportDistanceByCountry } });
    select('Purchase is for business purposes', 'no');
    save();
    await waitFor(() =>
      expect(updateExpenseDraft).toHaveBeenCalledWith(2, {
        eu_vat_facts: {
          route,
          transportDistanceByCountry,
          businessPurpose: false,
        },
      }),
    );
  });
  it('explains an invalid special fact even after its section is collapsed', async () => {
    mount();
    fireEvent.click(screen.getByText('Special service facts'));
    fireEvent.click(screen.getByRole('button', { name: 'Add journey leg' }));
    fireEvent.click(screen.getByText('Special service facts'));
    expect(
      await screen.findByRole('button', {
        name: 'Review special service facts',
      }),
    ).toBeVisible();
    expect(
      screen.getByRole('button', { name: 'Save tax facts' }),
    ).toBeDisabled();
    fireEvent.click(
      screen.getByRole('button', { name: 'Review special service facts' }),
    );
    expect(screen.getByLabelText('Journey 1 from')).toBeVisible();
  });
  it('clears the route key when the last journey is removed', async () => {
    mount({ eu_vat_facts: { route: [{ from: 'EE', to: 'FI' }] } });
    fireEvent.click(screen.getByRole('button', { name: 'Remove journey 1' }));
    save();
    await waitFor(() =>
      expect(updateExpenseDraft).toHaveBeenCalledWith(2, {
        eu_vat_facts: null,
      }),
    );
  });
  it('records individual journey legs requested by passenger transport preview', async () => {
    mount();
    fireEvent.click(screen.getByText('Special service facts'));
    fireEvent.click(screen.getByRole('button', { name: 'Add journey leg' }));
    select('Journey 1 from', 'ee');
    select('Journey 1 to', 'fi');
    save();
    await waitFor(() =>
      expect(updateExpenseDraft).toHaveBeenCalledWith(2, {
        eu_vat_facts: { route: [{ from: 'EE', to: 'FI' }] },
      }),
    );
  });

  it.each([{ businessPurpose: false }, { evidence: [] }])(
    'preserves remaining recorded facts when clearing the last country: %j',
    async (remaining) => {
      mount({
        eu_vat_facts: { ...remaining, receivingEstablishmentCountry: 'EE' },
      });
      select('Receiving establishment country', '');
      save();
      await waitFor(() =>
        expect(updateExpenseDraft).toHaveBeenCalledWith(2, {
          eu_vat_facts: remaining,
        }),
      );
    },
  );
  it('lets the operator clear an already saved empty fact set without inventing a fact first', async () => {
    mount({ eu_vat_facts: {} });
    expect(
      screen.getByRole('button', { name: 'Save tax facts' }),
    ).toBeEnabled();
    save();
    await waitFor(() =>
      expect(updateExpenseDraft).toHaveBeenCalledWith(2, {
        eu_vat_facts: null,
      }),
    );
  });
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
  it('clearing the last tax fact restores absent facts for domestic tax resolution', async () => {
    mount({ eu_vat_facts: { receivingEstablishmentCountry: 'EE' } });
    select('Receiving establishment country', 'E');
    expect(
      screen.getByRole('button', { name: 'Save tax facts' }),
    ).toBeDisabled();
    select('Receiving establishment country', '');
    save();
    await waitFor(() =>
      expect(updateExpenseDraft).toHaveBeenCalledWith(2, {
        eu_vat_facts: null,
      }),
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
