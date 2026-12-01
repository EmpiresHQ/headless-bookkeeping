import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../books/taxPreview', async (io) => ({
  ...(await io<typeof import('../books/taxPreview')>()),
  previewTaxEntries: vi.fn(),
}));
vi.mock('../books/postedEntry', async (io) => ({
  ...(await io<typeof import('../books/postedEntry')>()),
  getPostedEntry: vi.fn(),
}));
vi.mock('../reference/queries', async (io) => ({
  ...(await io<typeof import('../reference/queries')>()),
  useAccounts: vi.fn(),
  useVatCodes: vi.fn(),
}));
vi.mock('../queries/settings', async (io) => ({
  ...(await io<typeof import('../queries/settings')>()),
  useOrganization: vi.fn(),
}));

import { setToken } from '../auth';
import { HttpError, type ApiProblem } from '../auth';
import {
  previewTaxEntries,
  type TaxPreviewProjection,
} from '../books/taxPreview';
import { getPostedEntry } from '../books/postedEntry';
import { useAccounts, useVatCodes } from '../reference/queries';
import { useOrganization } from '../queries/settings';
import { DocumentEntries } from './DocumentEntries';

const ACCOUNTS = [
  {
    id: 1,
    code: 'EXPENSE_SOFTWARE',
    name: 'Software',
    type: 'expense',
    currency: null,
    parent_id: null,
    is_system: true,
  },
  {
    id: 2,
    code: 'AP',
    name: 'Accounts payable',
    type: 'liability',
    currency: null,
    parent_id: null,
    is_system: true,
  },
] as never;

const VAT_CODES = {
  plugin: {
    id: 'EE',
    jurisdiction: 'EE',
    statutory: true,
    note: null,
    capabilities: { oss: false, limitations: [] },
  },
  as_of: '2026-11-28',
  codes: [
    {
      code: 'EE_INPUT_24',
      label: 'Standard-rated domestic purchase',
      direction: 'input',
      purpose: '',
      lifecycle: 'current',
      owner: 'plugin',
      rate: { value: 0.24, basis: 'dated' },
      return_rows: {
        outputBaseRow: null,
        outputSubRow: null,
        acquisitionRow: null,
        vdCode: null,
        review: null,
      },
    },
  ],
} as never;

const projection = (
  over: Partial<TaxPreviewProjection> = {},
): TaxPreviewProjection => ({
  status: 'projected',
  object: { type: 'expense', id: 12, status: 'draft' },
  provisional: true,
  notice: 'Projection of the saved facts.',
  facts_fingerprint: 'a'.repeat(64),
  assumptions: [],
  tax_point_date: '2026-11-28',
  lines: [
    {
      account_code: 'EXPENSE_SOFTWARE',
      amount: 10000,
      currency: 'EUR',
      base_amount: 10000,
      fx_rate: 1,
      fx_rate_date: '2026-11-28',
      fx_rate_source: 'identity',
      vat_code: 'EE_INPUT_24',
      is_debit: true,
    },
    {
      account_code: 'AP',
      amount: 12400,
      currency: 'EUR',
      base_amount: 12400,
      fx_rate: 1,
      fx_rate_date: '2026-11-28',
      fx_rate_source: 'identity',
      vat_code: null,
      is_debit: false,
    },
  ],
  input_vat_entitlement: { numerator: 1, denominator: 1, basis: 'full' },
  measured_basis: { country: 'EE', base_currency: 'EUR' },
  bank_settlement: null,
  fx: { rate: 1, rate_date: '2026-11-28', source: 'identity' },
  ...over,
});

const ENTRY = {
  id: 55,
  voucher_number: 'V-2026-0007',
  tax_point_date: '2026-11-28',
  posted_at: 1,
  previous_hash: null,
  reverses_id: null,
  corrects_object_type: null,
  corrects_object_id: null,
  reason: null,
  vat_decision: null,
  input_vat_entitlement_basis: 'full',
  input_vat_deduction_numerator: 1,
  input_vat_deduction_denominator: 1,
  lines: [
    {
      id: 1,
      voucher_id: 55,
      account_id: 1,
      amount: 10000,
      currency: 'EUR',
      base_amount: 10000,
      fx_rate: 1,
      fx_rate_date: '2026-11-28',
      fx_rate_source: 'identity',
      vat_code: 'EE_INPUT_24',
      is_debit: true,
    },
    {
      id: 2,
      voucher_id: 55,
      account_id: 999999,
      amount: 2400,
      currency: 'EUR',
      base_amount: 2400,
      fx_rate: 1,
      fx_rate_date: '2026-11-28',
      fx_rate_source: 'identity',
      vat_code: 'HISTORICAL_OLD_CODE',
      is_debit: true,
    },
    {
      id: 3,
      voucher_id: 55,
      account_id: 2,
      amount: 12400,
      currency: 'EUR',
      base_amount: 12400,
      fx_rate: 1,
      fx_rate_date: '2026-11-28',
      fx_rate_source: 'identity',
      vat_code: null,
      is_debit: false,
    },
  ],
} as never;

function renderEntries(
  props: Partial<React.ComponentProps<typeof DocumentEntries>> = {},
) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <DocumentEntries
          type="expense"
          objectId={12}
          status="draft"
          version={['v1']}
          voucherId={null}
          {...props}
        />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  const rerender = (
    next: Partial<React.ComponentProps<typeof DocumentEntries>>,
  ) =>
    view.rerender(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <DocumentEntries
            type="expense"
            objectId={12}
            status="draft"
            version={['v1']}
            voucherId={null}
            {...props}
            {...next}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  return { ...view, rerender };
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  setToken('session-a');
  vi.mocked(useAccounts).mockReturnValue({
    data: ACCOUNTS,
    isError: false,
  } as never);
  vi.mocked(useVatCodes).mockReturnValue({ data: VAT_CODES } as never);
  vi.mocked(useOrganization).mockReturnValue({
    data: { base_currency: 'EUR' },
  } as never);
});

describe('DocumentEntries — draft/pending projection', () => {
  it('requests nothing before the explicit action and says edits must be saved', async () => {
    renderEntries();
    expect(previewTaxEntries).not.toHaveBeenCalled();
    expect(screen.getByText(/Save any open edits first/)).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Preview entries' }),
    ).toBeInTheDocument();
  });

  it('shows the projection as NOT a voucher, with both money bases and every leg', async () => {
    vi.mocked(previewTaxEntries).mockResolvedValue(projection());
    renderEntries();
    await userEvent.click(
      screen.getByRole('button', { name: 'Preview entries' }),
    );

    expect(await screen.findByText('projected')).toBeInTheDocument();
    expect(screen.getByText('not a voucher')).toBeInTheDocument();
    expect(previewTaxEntries).toHaveBeenCalledWith('expense', 12);
    // No invented voucher identity/number ever appears.
    expect(screen.queryByText(/PENDING|V-\d/)).toBeNull();
    // Document money and base money are both visible, per leg.
    expect(screen.getAllByText(/Dr 100\.00 €/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Cr 124\.00 €/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/base 100\.00 €/).length).toBeGreaterThan(0);
    // All legs share one rate, so its provenance is stated ONCE above the
    // table — every leg is still rendered, none dropped.
    expect(
      screen.getByText(/All lines at rate 1 · 2026-11-28 · identity/),
    ).toBeInTheDocument();
    expect(screen.queryByText(/^rate 1 · 2026-11-28/)).toBeNull();
    // Catalogue labels come from the authoritative directories.
    expect(screen.getByText('Software')).toBeInTheDocument();
    expect(
      screen.getByText(/EE_INPUT_24 · Standard-rated domestic purchase/),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('link', {
        name: 'EE_INPUT_24 · Standard-rated domestic purchase',
      }),
    ).toHaveAttribute('href', '/settings/vat-codes');
    expect(
      screen.getByText(/Deduction recorded by the projection: full/),
    ).toBeInTheDocument();
  });

  it('a re-preview clears the prior result first, so a failure leaves no success', async () => {
    vi.mocked(previewTaxEntries)
      .mockResolvedValueOnce(projection())
      .mockRejectedValueOnce(
        new HttpError(503, '503 : projection unavailable', null, {
          code: 'FX_RATE_UNAVAILABLE',
          missingFacts: [],
          howToResolve: null,
          reason: 'upstream_unavailable',
          retryable: true,
        }),
      );
    renderEntries();
    await userEvent.click(
      screen.getByRole('button', { name: 'Preview entries' }),
    );
    expect(await screen.findByText('projected')).toBeInTheDocument();

    await userEvent.click(
      screen.getByRole('button', { name: 'Preview entries again' }),
    );
    expect(await screen.findByText('FX_RATE_UNAVAILABLE')).toBeInTheDocument();
    // The earlier success is gone: nothing current is claimed.
    expect(screen.queryByText('projected')).toBeNull();
    expect(screen.queryByText('not a voucher')).toBeNull();
  });

  it('explains a background reload instead of silently emptying the panel', async () => {
    vi.mocked(previewTaxEntries).mockResolvedValue(projection());
    const { rerender } = renderEntries();
    await userEvent.click(
      screen.getByRole('button', { name: 'Preview entries' }),
    );
    expect(await screen.findByText('projected')).toBeInTheDocument();
    // The query re-read the same facts (focus/refetch): the version stamp
    // moves without a user edit.
    rerender({ version: ['v1', 12345] });
    expect(
      await screen.findByText(
        'Saved facts changed or were reloaded — preview the entries again.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText('projected')).toBeNull();
  });

  it('never displays an answer for another object (L4)', async () => {
    vi.mocked(previewTaxEntries).mockResolvedValue(
      projection({
        object: { type: 'sales_invoice', id: 999, status: 'draft' },
      }),
    );
    renderEntries();
    await userEvent.click(
      screen.getByRole('button', { name: 'Preview entries' }),
    );
    expect(
      await screen.findByText(
        'The projection answered for another document — request it again.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText('projected')).toBeNull();
  });

  it('names a bank-valued projection and says it is not reserved (M7)', async () => {
    vi.mocked(previewTaxEntries).mockResolvedValue(
      projection({
        bank_settlement: {
          bank_transaction_id: 42,
          statement_id: 7,
          claimed: false,
        },
      }),
    );
    renderEntries();
    await userEvent.click(
      screen.getByRole('button', { name: 'Preview entries' }),
    );
    expect(
      await screen.findByText(/Valued at bank line #42 — not reserved\./),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: 'Open the bank line' }),
    ).toHaveAttribute('href', '/bank/statements/7/tx/42');
  });

  it('routes a DIRECT place-of-supply country fact to Edit draft, not tax facts or the counterparty', async () => {
    const onEditFacts = vi.fn();
    const onOpenTaxFacts = vi.fn();
    vi.mocked(previewTaxEntries).mockRejectedValue(
      new HttpError(422, '422 : The place of supply is incomplete', null, {
        code: 'place_of_supply_country_missing',
        missingFacts: ['expense.place_of_supply_country'],
        howToResolve: 'PATCH /api/expenses/12 with place_of_supply_country.',
        reason: null,
        retryable: null,
      }),
    );
    renderEntries({ onEditFacts, onOpenTaxFacts, counterpartyId: 7 });
    await userEvent.click(
      screen.getByRole('button', { name: 'Preview entries' }),
    );

    const edit = await screen.findByRole('button', {
      name: 'Edit draft facts',
    });
    await userEvent.click(edit);
    expect(onEditFacts).toHaveBeenCalledTimes(1);
    expect(onOpenTaxFacts).not.toHaveBeenCalled();
    // "country" in a document fact is NOT a counterparty fact.
    expect(
      screen.queryByRole('link', {
        name: /counterparty|Open this counterparty/i,
      }),
    ).toBeNull();
    expect(screen.queryByRole('button', { name: 'Open tax facts' })).toBeNull();
  });

  it('routes a nested service-place rule refusal to the draft editor that edits that rule', async () => {
    vi.mocked(previewTaxEntries).mockRejectedValue(
      new HttpError(422, 'Inconsistent goods/service rule', null, {
        code: 'goods_service_conflict',
        missingFacts: ['expense.eu_vat_facts.servicePlaceRule'],
        howToResolve: 'Correct the recorded rule.',
        reason: null,
        retryable: null,
      }),
    );
    const onEditFacts = vi.fn();
    const onOpenTaxFacts = vi.fn();
    renderEntries({ onEditFacts, onOpenTaxFacts });
    await userEvent.click(
      screen.getByRole('button', { name: 'Preview entries' }),
    );
    await userEvent.click(
      await screen.findByRole('button', { name: 'Edit draft facts' }),
    );
    expect(onEditFacts).toHaveBeenCalledOnce();
    expect(screen.queryByRole('button', { name: 'Open tax facts' })).toBeNull();
  });

  it.each([
    ['long_term_hire_unsupported', 'national treatment for long-term hire'],
    [
      'passenger_apportionment_review',
      'route distances and national passenger treatment',
    ],
  ])(
    'does not offer an empty tax-facts remedy for unsupported %s',
    async (code, fact) => {
      vi.mocked(previewTaxEntries).mockRejectedValue(
        new HttpError(422, 'Long-term hire requires national review', null, {
          code,
          missingFacts: [`expense.eu_vat_facts.${fact}`],
          howToResolve: 'Have an accountant determine the national treatment.',
          reason: null,
          retryable: null,
        }),
      );
      renderEntries({ onOpenTaxFacts: vi.fn() });
      await userEvent.click(
        screen.getByRole('button', { name: 'Preview entries' }),
      );
      await screen.findByText(
        'Have an accountant determine the national treatment.',
      );
      expect(
        screen.queryByRole('button', { name: 'Open tax facts' }),
      ).toBeNull();
    },
  );

  it.each(['supplyDate (2011 or later)', 'document tax marking'])(
    'routes %s to the draft editor',
    async (fact) => {
      vi.mocked(previewTaxEntries).mockRejectedValue(
        new HttpError(422, 'Correct recorded document facts', null, {
          code: 'document_facts_conflict',
          missingFacts: [`expense.eu_vat_facts.${fact}`],
          howToResolve: 'Check the source document.',
          reason: null,
          retryable: null,
        }),
      );
      const onEditFacts = vi.fn();
      renderEntries({ onEditFacts, onOpenTaxFacts: vi.fn() });
      await userEvent.click(
        screen.getByRole('button', { name: 'Preview entries' }),
      );
      await userEvent.click(
        await screen.findByRole('button', { name: 'Edit draft facts' }),
      );
      expect(onEditFacts).toHaveBeenCalledOnce();
      expect(
        screen.queryByRole('button', { name: 'Open tax facts' }),
      ).toBeNull();
    },
  );

  it('routes a NESTED eu_vat_facts supplier-country fact to the tax-facts form only', async () => {
    const onEditFacts = vi.fn();
    const onOpenTaxFacts = vi.fn();
    vi.mocked(previewTaxEntries).mockRejectedValue(
      new HttpError(422, '422 : The EU VAT facts are incomplete', null, {
        code: 'input_deduction_evidence_missing',
        missingFacts: ['expense.eu_vat_facts.supplierEstablishmentCountry'],
        howToResolve: 'Record the EU VAT facts, then preview again.',
        reason: null,
        retryable: null,
      }),
    );
    renderEntries({ onEditFacts, onOpenTaxFacts, counterpartyId: 7 });
    await userEvent.click(
      screen.getByRole('button', { name: 'Preview entries' }),
    );

    const taxFacts = await screen.findByRole('button', {
      name: 'Open tax facts',
    });
    await userEvent.click(taxFacts);
    expect(onOpenTaxFacts).toHaveBeenCalledTimes(1);
    expect(onEditFacts).not.toHaveBeenCalled();
    // `supplierEstablishmentCountry` is a document fact, not the counterparty.
    expect(
      screen.queryByRole('link', {
        name: /counterparty|Open this counterparty/i,
      }),
    ).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Edit draft facts' }),
    ).toBeNull();
  });

  it('routes an invoice supply-fact refusal to the draft’s own editor (M4)', async () => {
    const onEditFacts = vi.fn();
    vi.mocked(previewTaxEntries).mockRejectedValue(
      new HttpError(422, '422 : The supply type is unknown', null, {
        code: 'supply_type_unknown',
        missingFacts: [
          "sales_invoice.supply_type (or the customer entity's goods_vs_services)",
        ],
        howToResolve: 'PATCH /api/sales-invoices/12 with supply_type.',
        reason: null,
        retryable: null,
      }),
    );
    renderEntries({
      type: 'sales_invoice',
      onEditFacts,
      factsActionLabel: 'Edit draft facts',
    });
    await userEvent.click(
      screen.getByRole('button', { name: 'Preview entries' }),
    );
    await userEvent.click(
      await screen.findByRole('button', { name: 'Edit draft facts' }),
    );
    expect(onEditFacts).toHaveBeenCalledTimes(1);
  });

  it('shows an explicit unavailable total instead of an inexact sum', async () => {
    const max = Number.MAX_SAFE_INTEGER;
    vi.mocked(previewTaxEntries).mockResolvedValue(
      projection({
        lines: [
          {
            account_code: 'A',
            amount: max,
            currency: 'EUR',
            base_amount: max,
            fx_rate: 1,
            fx_rate_date: null,
            fx_rate_source: null,
            vat_code: null,
            is_debit: true,
          },
          {
            account_code: 'B',
            amount: max,
            currency: 'EUR',
            base_amount: max,
            fx_rate: 1,
            fx_rate_date: null,
            fx_rate_source: null,
            vat_code: null,
            is_debit: true,
          },
          {
            account_code: 'C',
            amount: max,
            currency: 'EUR',
            base_amount: max,
            fx_rate: 1,
            fx_rate_date: null,
            fx_rate_source: null,
            vat_code: null,
            is_debit: false,
          },
          {
            account_code: 'D',
            amount: max,
            currency: 'EUR',
            base_amount: max,
            fx_rate: 1,
            fx_rate_date: null,
            fx_rate_source: null,
            vat_code: null,
            is_debit: false,
          },
        ],
      }),
    );
    renderEntries();
    await userEvent.click(
      screen.getByRole('button', { name: 'Preview entries' }),
    );
    expect(
      await screen.findByText(
        /Totals unavailable for EUR — the exact sum exceeds the integer range/,
      ),
    ).toBeInTheDocument();
    // No rounded/misleading total is printed.
    expect(screen.queryByText(/Σ Dr/)).toBeNull();
    expect(screen.queryByText(/Σ Cr/)).toBeNull();
  });

  it('shows debit/credit totals per currency from the server amounts (L1)', async () => {
    vi.mocked(previewTaxEntries).mockResolvedValue(
      projection({
        lines: [
          {
            account_code: 'A',
            amount: 10000,
            currency: 'USD',
            base_amount: 9200,
            fx_rate: 0.92,
            fx_rate_date: '2026-11-28',
            fx_rate_source: 'ECB',
            vat_code: null,
            is_debit: true,
          },
          {
            account_code: 'B',
            amount: 10000,
            currency: 'USD',
            base_amount: 9200,
            fx_rate: 0.92,
            fx_rate_date: '2026-11-28',
            fx_rate_source: 'ECB',
            vat_code: null,
            is_debit: false,
          },
        ],
      }),
    );
    renderEntries();
    await userEvent.click(
      screen.getByRole('button', { name: 'Preview entries' }),
    );
    expect(
      await screen.findByText(/Σ Dr 100\.00 USD \/ base 92\.00 €/),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Σ Cr 100\.00 USD \/ base 92\.00 €/),
    ).toBeInTheDocument();
    // The differing rate is shown once, above the table, not per line.
    expect(
      screen.getByText(/All lines at rate 0\.92 · 2026-11-28 · ECB/),
    ).toBeInTheDocument();
  });

  it('drops a shown projection when the saved facts change (same id)', async () => {
    vi.mocked(previewTaxEntries).mockResolvedValue(projection());
    const { rerender } = renderEntries();
    await userEvent.click(
      screen.getByRole('button', { name: 'Preview entries' }),
    );
    expect(await screen.findByText('projected')).toBeInTheDocument();

    // A saved edit (same id) changes the version snapshot.
    rerender({ version: ['v2'] });
    await waitFor(() => expect(screen.queryByText('projected')).toBeNull());
    expect(
      screen.getByRole('button', { name: 'Preview entries' }),
    ).toBeInTheDocument();

    // A fresh explicit action fetches the new facts.
    await userEvent.click(
      screen.getByRole('button', { name: 'Preview entries' }),
    );
    expect(previewTaxEntries).toHaveBeenCalledTimes(2);
  });

  it('explains why missing-fact guidance disappeared after a same-document reload', async () => {
    vi.mocked(previewTaxEntries).mockRejectedValue(
      new HttpError(422, '422 : Missing recipient status', null, {
        code: 'eu_vat_facts_missing',
        missingFacts: ['expense.eu_vat_facts.recipientStatus'],
        howToResolve: 'Record recipient status.',
        reason: null,
        retryable: null,
      }),
    );
    const view = renderEntries({ onOpenTaxFacts: vi.fn() });
    await userEvent.click(
      screen.getByRole('button', { name: 'Preview entries' }),
    );
    await screen.findByRole('button', { name: 'Open tax facts' });
    view.rerender({ version: ['v1', 12345] });
    expect(
      await screen.findByText(/Saved facts changed or were reloaded/),
    ).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Open tax facts' })).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Preview entries' }),
    ).toBeEnabled();
    view.rerender({ objectId: 13 });
    expect(
      screen.queryByText(/Saved facts changed or were reloaded/),
    ).toBeNull();
  });

  it('does not carry missing-fact guidance into another session', async () => {
    vi.mocked(previewTaxEntries).mockRejectedValue(
      new HttpError(422, 'Missing recipient status', null, {
        code: 'eu_vat_facts_missing',
        missingFacts: ['expense.eu_vat_facts.recipientStatus'],
        howToResolve: 'Record recipient status.',
        reason: null,
        retryable: null,
      }),
    );
    const view = renderEntries({ onOpenTaxFacts: vi.fn() });
    await userEvent.click(
      screen.getByRole('button', { name: 'Preview entries' }),
    );
    await screen.findByRole('button', { name: 'Open tax facts' });
    setToken('session-b');
    view.rerender({});
    expect(screen.queryByRole('button', { name: 'Open tax facts' })).toBeNull();
  });

  it('does not carry a reload notice into another session', async () => {
    vi.mocked(previewTaxEntries).mockResolvedValue(projection());
    const view = renderEntries();
    await userEvent.click(
      screen.getByRole('button', { name: 'Preview entries' }),
    );
    await screen.findByText('projected');
    view.rerender({ version: ['v2'] });
    await screen.findByText(/Saved facts changed or were reloaded/);
    setToken('session-b');
    view.rerender({ version: ['v2'] });
    expect(
      screen.queryByText(/Saved facts changed or were reloaded/),
    ).toBeNull();
  });

  it('explains a discarded in-flight preview after reloading the same document', async () => {
    let resolve!: (p: TaxPreviewProjection) => void;
    vi.mocked(previewTaxEntries).mockReturnValue(
      new Promise<TaxPreviewProjection>((r) => {
        resolve = r;
      }),
    );
    const view = renderEntries();
    await userEvent.click(
      screen.getByRole('button', { name: 'Preview entries' }),
    );
    view.rerender({ version: ['v1', 12345] });
    await act(async () => {
      resolve(projection());
    });
    expect(screen.queryByText('projected')).toBeNull();
    expect(
      await screen.findByText(/Saved facts changed or were reloaded/),
    ).toBeVisible();
    expect(
      screen.getByRole('button', { name: 'Preview entries' }),
    ).toBeEnabled();
  });

  it('ignores an in-flight answer after switching document identity', async () => {
    let resolve!: (p: TaxPreviewProjection) => void;
    vi.mocked(previewTaxEntries).mockReturnValue(
      new Promise<TaxPreviewProjection>((r) => {
        resolve = r;
      }),
    );
    const { rerender } = renderEntries();
    await userEvent.click(
      screen.getByRole('button', { name: 'Preview entries' }),
    );
    rerender({ objectId: 13, version: ['v1'] });
    resolve(projection());
    await waitFor(() => expect(previewTaxEntries).toHaveBeenCalledTimes(1));
    expect(screen.queryByText('projected')).toBeNull();
  });

  it('ignores an in-flight answer after a session change', async () => {
    let resolve!: (p: TaxPreviewProjection) => void;
    vi.mocked(previewTaxEntries).mockReturnValue(
      new Promise<TaxPreviewProjection>((r) => {
        resolve = r;
      }),
    );
    renderEntries();
    await userEvent.click(
      screen.getByRole('button', { name: 'Preview entries' }),
    );
    // Another tab signs in: this session's answer must not land.
    setToken('session-b');
    resolve(projection());
    await waitFor(() => expect(previewTaxEntries).toHaveBeenCalled());
    expect(screen.queryByText('projected')).toBeNull();
  });

  it('shows typed missing facts with the server’s guidance and existing links', async () => {
    const problem: ApiProblem = {
      code: 'input_deduction_evidence_missing',
      missingFacts: [
        'expense.eu_vat_facts.businessPurpose',
        'entity.tax_status',
      ],
      howToResolve: 'Record the tax facts, then preview again.',
      reason: null,
      retryable: null,
    };
    vi.mocked(previewTaxEntries).mockRejectedValue(
      new HttpError(422, '422 : The facts are incomplete', null, problem),
    );
    const onEditFacts = vi.fn();
    const onOpenTaxFacts = vi.fn();
    renderEntries({ onEditFacts, onOpenTaxFacts, counterpartyId: 7 });
    await userEvent.click(
      screen.getByRole('button', { name: 'Preview entries' }),
    );

    expect(
      await screen.findByText('input_deduction_evidence_missing'),
    ).toBeInTheDocument();
    expect(
      screen.getByText('expense.eu_vat_facts.businessPurpose'),
    ).toBeInTheDocument();
    // The API's own instruction sits under a disclosure.
    await userEvent.click(screen.getByText('What the server suggests'));
    expect(
      screen.getByText('Record the tax facts, then preview again.'),
    ).toBeInTheDocument();
    // No zero-tax projection is ever rendered from a refusal.
    expect(screen.queryByText('projected')).toBeNull();
    await userEvent.click(
      screen.getByRole('button', { name: 'Open tax facts' }),
    );
    expect(onOpenTaxFacts).toHaveBeenCalledTimes(1);
    expect(onEditFacts).not.toHaveBeenCalled();
    // The entity fact links the DOCUMENT's counterparty directly (M3).
    expect(
      screen.getByRole('link', { name: 'Open this counterparty' }),
    ).toHaveAttribute('href', '/settings/entities/7');
  });

  it('routes a sale VAT amount refusal to the draft editor', async () => {
    vi.mocked(previewTaxEntries).mockRejectedValue(
      new HttpError(
        422,
        'VAT amount does not match the recorded sale facts',
        null,
        {
          code: 'sale_vat_amount_mismatch',
          missingFacts: [
            'vat_amount=100 (expected 240 for the supply on 2026-11-28)',
          ],
          howToResolve: null,
          reason: null,
          retryable: null,
        },
      ),
    );
    const onEditFacts = vi.fn();
    renderEntries({ type: 'sales_invoice', onEditFacts });
    await userEvent.click(
      screen.getByRole('button', { name: 'Preview entries' }),
    );
    await userEvent.click(
      await screen.findByRole('button', { name: 'Edit draft facts' }),
    );
    expect(onEditFacts).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('link', { name: /counterpart/ })).toBeNull();
  });

  it('reloads the document on a typed 409 and says nothing stale is shown', async () => {
    const onStale = vi.fn();
    vi.mocked(previewTaxEntries).mockRejectedValue(
      new HttpError(409, '409 : Facts moved while projecting.', null, {
        code: 'tax_preview_facts_moved',
        missingFacts: [],
        howToResolve: null,
        reason: null,
        retryable: true,
      }),
    );
    const view = renderEntries({ onStale });
    await userEvent.click(
      screen.getByRole('button', { name: 'Preview entries' }),
    );
    expect(
      await screen.findByText('The saved facts changed while projecting'),
    ).toBeInTheDocument();
    expect(onStale).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('projected')).toBeNull();
    view.rerender({ version: ['refreshed'] });
    expect(
      screen.getByText(
        'Saved facts changed or were reloaded — preview the entries again.',
      ),
    ).toBeInTheDocument();
  });

  it('offers a human next step for a 409 when nothing can be reloaded', async () => {
    vi.mocked(previewTaxEntries).mockRejectedValue(
      new HttpError(409, '409 : Facts moved while projecting.', null, {
        code: 'tax_preview_facts_moved',
        missingFacts: [],
        howToResolve: null,
        reason: null,
        retryable: true,
      }),
    );
    // No onStale wired (a screen that cannot refetch): the message still says
    // nothing current was shown, and a retry is possible.
    renderEntries();
    await userEvent.click(
      screen.getByRole('button', { name: 'Preview entries' }),
    );
    expect(
      await screen.findByText('The saved facts changed while projecting'),
    ).toBeInTheDocument();
    expect(screen.getByText(/Trying again is possible/)).toBeInTheDocument();
    expect(screen.queryByText('projected')).toBeNull();
  });
});

describe('DocumentEntries — posted read', () => {
  it('reads the immutable posted entry and never previews or mutates', async () => {
    vi.mocked(getPostedEntry).mockResolvedValue(ENTRY);
    renderEntries({ status: 'posted', voucherId: 55 });

    expect(await screen.findByText('V-2026-0007')).toBeInTheDocument();
    expect(getPostedEntry).toHaveBeenCalledWith(55);
    expect(previewTaxEntries).not.toHaveBeenCalled();
    expect(
      screen.queryByRole('button', { name: /Preview entries/ }),
    ).toBeNull();
    expect(screen.getByText(/immutable history/)).toBeInTheDocument();
    // Stored amounts, both bases, VAT label from the directory.
    expect(screen.getByText(/Dr 100\.00 €/)).toBeInTheDocument();
    expect(screen.getAllByText(/Cr 124\.00 €/).length).toBeGreaterThan(0);
    expect(screen.getByText('Software')).toBeInTheDocument();
    expect(
      screen.getByText(/EE_INPUT_24 · Standard-rated domestic purchase/),
    ).toBeInTheDocument();
    // A historical code the directory no longer lists stays visible, raw.
    expect(screen.getByText('HISTORICAL_OLD_CODE')).toBeInTheDocument();
    // An unresolved account is plain text with its id — no bogus code/URL.
    expect(
      screen.getByText('Account id 999999 — name not loaded'),
    ).toBeInTheDocument();
    expect(screen.queryByText(/settings\/accounts\/%23999999/)).toBeNull();
    // One shared rate provenance line above the table.
    expect(
      screen.getByText(/All lines at rate 1 · 2026-11-28 · identity/),
    ).toBeInTheDocument();
  });

  it('labels a corrected document as showing its CURRENT entry, chain unavailable', async () => {
    // After a correction the object's voucher_id names the CORRECTED entry
    // (corrections.service.ts) — not the original, and not the reversal.
    vi.mocked(getPostedEntry).mockResolvedValue({
      ...(ENTRY as Record<string, unknown>),
      voucher_number: 'V-2026-0009',
      reverses_id: null,
      corrects_object_type: 'expense',
      corrects_object_id: 12,
      reason: 'Wrong VAT rate',
    } as never);
    renderEntries({ status: 'reversed', voucherId: 56 });
    expect(
      await screen.findByText(/A correction of expense #12\./),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'This document was corrected. The entry shown is the current corrected entry; earlier entries are not available in this view.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByText(/Reason: Wrong VAT rate/)).toBeInTheDocument();
    // The original entry's number is not shown as this one's.
    expect(screen.queryByText('V-2026-0007')).toBeNull();
  });

  it('never labels a non-posted status as a posted entry', async () => {
    renderEntries({ status: 'cancelled', voucherId: null });
    expect(
      screen.getByText('This document is cancelled — no entries view applies.'),
    ).toBeInTheDocument();
    expect(screen.queryByText('Posted entry')).toBeNull();
    expect(
      screen.queryByText('No posted entry is linked to this document.'),
    ).toBeNull();
    expect(previewTaxEntries).not.toHaveBeenCalled();
    expect(getPostedEntry).not.toHaveBeenCalled();
  });

  it('says a missing ledger link plainly — never an empty balanced entry', async () => {
    renderEntries({ status: 'posted', voucherId: null });
    expect(
      screen.getByText('No posted entry is linked to this document.'),
    ).toBeInTheDocument();
    expect(getPostedEntry).not.toHaveBeenCalled();
    expect(previewTaxEntries).not.toHaveBeenCalled();
  });

  it('labels an unknown base currency explicitly instead of guessing EUR', async () => {
    vi.mocked(useOrganization).mockReturnValue({
      data: { base_currency: null },
    } as never);
    vi.mocked(getPostedEntry).mockResolvedValue(ENTRY);
    renderEntries({ status: 'posted', voucherId: 55 });
    expect(
      await screen.findByText(/base 100\.00 \(currency not recorded\)/),
    ).toBeInTheDocument();
    expect(screen.queryByText(/base 100\.00 €/)).toBeNull();
  });

  it('keeps a repeated code/amount/direction line unique in the list', async () => {
    const repeated = projection().lines[0];
    vi.mocked(previewTaxEntries).mockResolvedValue(
      projection({ lines: [repeated, { ...repeated }, { ...repeated }] }),
    );
    const warn = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    renderEntries();
    await userEvent.click(
      screen.getByRole('button', { name: 'Preview entries' }),
    );
    await screen.findByText('projected');
    const duplicateKeyWarning = warn.mock.calls.some((args) =>
      String(args[0]).includes('same key'),
    );
    expect(duplicateKeyWarning).toBe(false);
    warn.mockRestore();
  });

  it('offers a retry when the ledger read fails', async () => {
    vi.mocked(getPostedEntry).mockRejectedValue(new Error('503 ledger down'));
    renderEntries({ status: 'posted', voucherId: 55 });
    expect(await screen.findByText('503 ledger down')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });
});
