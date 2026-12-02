import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppToaster } from '../ui/toast';
import { CorrectSheet } from './CorrectSheet';

vi.mock('../api', async (io) => ({
  ...(await io<typeof import('../api')>()),
  correctExpense: vi.fn(),
  correctInvoice: vi.fn(),
  getCategories: vi.fn(),
}));
import { correctExpense, getCategories } from '../api';
import { UnsavedChangesProvider } from '../lib/unsavedChanges';

beforeEach(() => {
  vi.clearAllMocks();
});

function mount(props: Partial<Parameters<typeof CorrectSheet>[0]> = {}) {
  vi.mocked(getCategories).mockResolvedValue([
    { key: 'rent', label: 'Rent', accountCode: 'X' },
    { key: 'fuel', label: 'Fuel', accountCode: 'Y' },
  ] as never);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const onDone = vi.fn();
  render(
    <QueryClientProvider client={qc}>
      <UnsavedChangesProvider onUnauthorized={() => undefined}>
        <MemoryRouter initialEntries={['/books/expenses/12']}>
          <AppToaster />
          <Routes>
            <Route
              path="/books/expenses/:id"
              element={
                <CorrectSheet
                  currency="EUR"
                  open
                  onOpenChange={() => undefined}
                  objectType="expense"
                  objectId={12}
                  grossCents={65000}
                  vatCents={11721}
                  category="rent"
                  onDone={onDone}
                  {...props}
                />
              }
            />
            <Route
              path="/books/credit-notes/new"
              element={<div>CN FORM</div>}
            />
          </Routes>
        </MemoryRouter>
      </UnsavedChangesProvider>
    </QueryClientProvider>,
  );
  return { onDone };
}

describe('CorrectSheet', () => {
  it('financial: prefilled euros, mandatory reason, outcome-stating submit, cents on the wire', async () => {
    vi.mocked(correctExpense).mockResolvedValue({
      outcome: 'posted_reversal_and_correction',
      redirected: false,
    } as never);
    const { onDone } = mount();
    const gross = await screen.findByLabelText('New gross (€)');
    expect(gross).toHaveValue('650.00');
    // Reason empty → primary disabled:
    const submit = screen.getByRole('button', { name: /Post correction/ });
    expect(submit).toBeDisabled();
    fireEvent.change(gross, { target: { value: '605,00' } });
    fireEvent.change(screen.getByLabelText('New VAT (€)'), {
      target: { value: '109.10' },
    });
    fireEvent.change(screen.getByLabelText('Reason'), {
      target: { value: 'OCR misread the total' },
    });
    expect(
      screen.getByRole('button', { name: 'Post correction · −605.00 €' }),
    ).toBeEnabled();
    fireEvent.click(
      screen.getByRole('button', { name: 'Post correction · −605.00 €' }),
    );
    await waitFor(() =>
      expect(correctExpense).toHaveBeenCalledWith(12, {
        kind: 'financial',
        reason: 'OCR misread the total',
        patch: { gross_amount: 60500, vat_amount: 10910, category: 'rent' },
      }),
    );
    expect(onDone).toHaveBeenCalled();
  });

  it('states the locked-period redirect in the receipt', async () => {
    vi.mocked(correctExpense).mockResolvedValue({
      outcome: 'posted_reversal_and_correction',
      redirected: true,
      redirectedToPeriodId: 5,
    } as never);
    mount();
    fireEvent.change(await screen.findByLabelText('Reason'), {
      target: { value: 'late fix' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Post correction/ }));
    expect(
      await screen.findByText(/landed in the current open period/i),
    ).toBeInTheDocument();
  });

  it('offers no cosmetic/metadata option — PDF replacement is a presentation revision', async () => {
    mount();
    expect(await screen.findByLabelText(/Financial/)).toBeInTheDocument();
    expect(screen.queryByLabelText(/Cosmetic/)).toBeNull();
    expect(screen.queryByText(/nothing changes in the books/i)).toBeNull();
    expect(screen.getByText(/lands in the audit trail/i)).toBeInTheDocument();
  });

  it('unsupported_status: the object was already corrected — no false success toast, sheet closes, queries invalidate', async () => {
    vi.mocked(correctExpense).mockResolvedValue({
      outcome: 'unsupported_status',
    } as never);
    const onOpenChange = vi.fn();
    const { onDone } = mount({ onOpenChange });
    fireEvent.change(await screen.findByLabelText('Reason'), {
      target: { value: 'trying to fix a typo' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Post correction/ }));
    expect(
      await screen.findByText(
        /already corrected, and a correction can be made only once/i,
      ),
    ).toBeInTheDocument();
    // No success toast — "Correction posted" would be a lie here.
    expect(screen.queryByText(/Correction posted/)).toBeNull();
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(onDone).toHaveBeenCalled();
  });

  it('credit note branch NAVIGATES to the prefilled form — no /correct call', async () => {
    mount();
    fireEvent.click(await screen.findByLabelText(/Credit note/));
    expect(
      screen.getByRole('link', { name: 'Open the credit-note form' }),
    ).toHaveAttribute('href', '/books/credit-notes/new?type=expense&id=12');
    fireEvent.click(
      screen.getByRole('link', { name: 'Open the credit-note form' }),
    );
    expect(await screen.findByText('CN FORM')).toBeInTheDocument();
    expect(correctExpense).not.toHaveBeenCalled();
  });
});

it('labels correction fields and the posted amount in the original currency', async () => {
  mount({ currency: 'USD' });
  expect(await screen.findByLabelText('New gross (USD)')).toHaveValue('650.00');
  expect(screen.getByLabelText('New VAT (USD)')).toHaveValue('117.21');
  expect(
    screen.getByRole('button', { name: 'Post correction · −650.00 USD' }),
  ).toBeInTheDocument();
});
