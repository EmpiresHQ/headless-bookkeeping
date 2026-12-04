import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ExpenseDetail } from '../api';
import { clearToken, setToken } from '../auth';
import { TaxFactSuggestions } from './TaxFactSuggestions';
import { suggestExpenseTaxFacts, type TaxSuggestions } from './taxSuggestions';
vi.mock('./taxSuggestions', () => ({ suggestExpenseTaxFacts: vi.fn() }));
const detail: ExpenseDetail = {
  id: 2,
  document_id: 3,
  supplier_id: 4,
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
const response: TaxSuggestions = {
  expenseContext: detail,
  suggestions: [
    {
      field: 'recipientStatus',
      value: 'taxable_business',
      reason: 'Captured buyer matches organization',
      evidence: [{ source: 'document', reference: 'Buyer Example OÜ' }],
    },
  ],
};
beforeEach(() => {
  vi.clearAllMocks();
  clearToken();
});
afterEach(cleanup);
describe('tax suggestion ownership', () => {
  it('refuses suggestions for a saved expense newer than the open form', async () => {
    vi.mocked(suggestExpenseTaxFacts).mockResolvedValue({
      ...response,
      expenseContext: { ...detail, supplier_id: 99 },
    });
    const onConfirm = vi.fn();
    render(
      <TaxFactSuggestions
        detail={detail}
        facts={{}}
        open
        onConfirm={onConfirm}
      />,
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Suggest missing facts' }),
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Reload the expense',
    );
    expect(
      screen.queryByRole('button', { name: /Confirm Recipient/ }),
    ).not.toBeInTheDocument();
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('drops an answer if the saved expense changes during generation', async () => {
    let resolve!: (value: TaxSuggestions) => void;
    vi.mocked(suggestExpenseTaxFacts).mockReturnValue(
      new Promise((r) => {
        resolve = r;
      }),
    );
    const onConfirm = vi.fn();
    const view = render(
      <TaxFactSuggestions
        detail={detail}
        facts={{}}
        open
        onConfirm={onConfirm}
      />,
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Suggest missing facts' }),
    );
    view.rerender(
      <TaxFactSuggestions
        detail={{ ...detail, supplier_id: 6 }}
        facts={{}}
        open
        onConfirm={onConfirm}
      />,
    );
    resolve(response);
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Suggest missing facts' }),
      ).toBeEnabled(),
    );
    expect(
      screen.queryByText('Captured buyer matches organization'),
    ).not.toBeInTheDocument();
    expect(onConfirm).not.toHaveBeenCalled();
  });
  it('does not show a late answer after authentication changes', async () => {
    let resolve!: (value: TaxSuggestions) => void;
    vi.mocked(suggestExpenseTaxFacts).mockReturnValue(
      new Promise((r) => {
        resolve = r;
      }),
    );
    const onConfirm = vi.fn();
    const view = render(
      <TaxFactSuggestions
        detail={detail}
        facts={{}}
        open
        onConfirm={onConfirm}
      />,
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Suggest missing facts' }),
    );
    setToken('synthetic-new-session');
    resolve(response);
    view.rerender(
      <TaxFactSuggestions
        detail={detail}
        facts={{}}
        open
        onConfirm={onConfirm}
      />,
    );
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Suggest missing facts' }),
      ).toBeEnabled(),
    );
    expect(
      screen.queryByText('Captured buyer matches organization'),
    ).not.toBeInTheDocument();
    expect(onConfirm).not.toHaveBeenCalled();
  });
});
