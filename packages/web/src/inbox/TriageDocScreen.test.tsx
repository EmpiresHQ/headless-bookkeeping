import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { RouterProvider, createMemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  getNeedsTriageItems: vi.fn(),
  getPendingApprovals: vi.fn(),
  getDocumentDetails: vi.fn(),
  getDocumentReclassify: vi.fn(),
  getPendingDraft: vi.fn(),
  getCategories: vi.fn(),
  getEntities: vi.fn(),
  getExpenses: vi.fn(),
  getExpense: vi.fn(),
  completeDocument: vi.fn(),
  retryDocument: vi.fn(),
  deleteDocument: vi.fn(),
  resolveSupplier: vi.fn(),
  manualClassify: vi.fn(),
  fetchDocumentPreviewObjectUrl: vi.fn(),
  openSignedDocument: vi.fn(),
}));

vi.mock('../queries/inbox', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../queries/inbox')>()),
  invalidateInbox: vi.fn(),
}));

import * as api from '../api';
import type { Entity, NeedsTriageItem } from '../api';
import { invalidateInbox } from '../queries/inbox';
import { TriageDocScreen } from './TriageDocScreen';
import { UnsavedChangesProvider } from '../lib/unsavedChanges';
import type { QueueRun } from './queueRun';

const ITEM = (over: Partial<NeedsTriageItem> = {}): NeedsTriageItem => ({
  id: 12,
  filename: 'cheque_scan_038.jpg',
  created_at: 100,
  reason: 'AI confidence 0.41 below threshold 0.8',
  reason_type: 'low_confidence',
  ...over,
});

const SUPPLIER: Entity = {
  id: 3,
  role: 'supplier',
  country: 'EE',
  name: 'Circle K Eesti AS',
  goods_vs_services: null,
  tax_status: null,
};

/** Persisted-details payload keyed by document id — lets one
 *  mockImplementation serve BOTH docs so the remount pin can tell 12's
 *  prefill from 13's. */
const DETAILS = (id: number, grossAmount: number, vatAmount: number) => ({
  document_id: id,
  ocr: { ok: true as const, markdown: 'x' },
  classification: {
    ok: true as const,
    result: {
      kind: 'new_expense',
      document_type: 'receipt',
      gross_amount: grossAmount,
      vat_amount: vatAmount,
      currency: 'EUR',
      tax_point_date: '2026-07-01',
      category: 'fuel',
      document_vat_marking: null,
      supplier_invoice_number: null,
      confidence: 0.41,
    },
  },
});

/** Opens the classify sheet, waits for its prefill, picks the supplier and
 *  submits — the shared choreography of the two remount-discipline tests. */
async function openClassifyPickSupplierAndSubmit(grossDisplay: string) {
  fireEvent.click(
    await screen.findByRole('button', { name: 'Review extracted data' }),
  );
  expect(await screen.findByDisplayValue(grossDisplay)).toBeInTheDocument();
  fireEvent.change(screen.getByPlaceholderText(/search suppliers/i), {
    target: { value: 'circle' },
  });
  fireEvent.click(screen.getByRole('button', { name: /Circle K Eesti AS/ }));
  const submit = screen.getByRole('button', {
    name: `Create expense · −${grossDisplay} €`,
  });
  await waitFor(() => expect(submit).toBeEnabled());
  fireEvent.click(submit);
  // Wait for finishTriage's full synchronous body (through its trailing
  // await invalidateInbox) to have run — both outcome branches call it last,
  // so this is the settling point for setSheet/toastOk-or-Err/navigate
  // that would otherwise land outside act() between this helper returning
  // and the caller's next await.
  await waitFor(() => expect(invalidateInbox).toHaveBeenCalled());
}

/** The queue run these tests process in (issue #253): opened from the
 *  triage list, in its rendered order. `null` = single-item entry (deep link,
 *  Books). */
const QUEUE: QueueRun = {
  seg: 'triage',
  members: ['/inbox/doc/13', '/inbox/doc/12'],
};

function renderAt(path: string, run: QueueRun | null = QUEUE) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const router = createMemoryRouter(
    [
      { path: '/inbox', element: <p>queue</p> },
      { path: '/inbox/doc/:id', element: <TriageDocScreen /> },
      { path: '/inbox/approval/:id', element: <p>approval detail</p> },
    ],
    {
      initialEntries: [{ pathname: path, state: run ? { hbkRun: run } : null }],
    },
  );
  render(
    <QueryClientProvider client={client}>
      <UnsavedChangesProvider onUnauthorized={() => undefined}>
        <RouterProvider router={router} />
      </UnsavedChangesProvider>
    </QueryClientProvider>,
  );
  return router;
}

describe('TriageDocScreen', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api.getNeedsTriageItems).mockResolvedValue([
      ITEM(),
      ITEM({ id: 13, filename: 'later.pdf', created_at: 200 }),
    ]);
    vi.mocked(api.getPendingApprovals).mockResolvedValue([]);
    vi.mocked(api.getDocumentDetails).mockResolvedValue({
      document_id: 12,
      ocr: { ok: true, markdown: 'CIRCLE K 48.20 …' },
      classification: {
        ok: true,
        result: {
          kind: 'new_expense',
          document_type: 'receipt',
          gross_amount: 4820,
          vat_amount: 867,
          currency: 'EUR',
          tax_point_date: '2026-07-01',
          category: 'fuel',
          document_vat_marking: null,
          supplier_invoice_number: null,
          confidence: 0.41,
        },
      },
    });
    vi.mocked(api.getCategories).mockResolvedValue([]);
    vi.mocked(api.getEntities).mockResolvedValue([]);
    vi.mocked(api.getExpenses).mockResolvedValue([]);
    vi.mocked(api.fetchDocumentPreviewObjectUrl).mockRejectedValue(
      new Error('no preview'),
    );
  });

  it('renders document 195 with a possible-duplicate reason and allows review without booking', async () => {
    vi.mocked(api.getNeedsTriageItems).mockResolvedValue([
      ITEM({
        id: 195,
        reason_type: 'possible_duplicate',
        reason:
          'possible duplicate of expense #113: same supplier and invoice number 2AUEKTA3 0002.',
      }),
    ]);
    vi.mocked(api.getExpense).mockResolvedValue({
      id: 113,
      document_id: 194,
      supplier_id: 51,
      category: 'software',
      gross_amount: 400,
      vat_amount: 0,
      currency: 'EUR',
      tax_point_date: '2026-09-10',
      status: 'posted',
      supplier_invoice_number: '2AUEKTA3 0002',
      ai_confidence: null,
      claimant_id: null,
      created_at: 100,
    });
    renderAt('/inbox/doc/195');
    expect(
      await screen.findByRole('heading', {
        name: 'This purchase may already be booked',
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Archive without booking' }),
    ).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole('button', { name: 'Review possible duplicate' }),
    );
    await waitFor(() =>
      expect(api.getDocumentDetails).toHaveBeenCalledWith(195),
    );
    expect(
      await screen.findByRole('link', { name: 'Open existing expense' }),
    ).toHaveAttribute('href', '/books/expenses/113');
    expect(
      screen.getByRole('link', { name: 'Open existing document' }),
    ).toHaveAttribute('href', '/books/documents/194');
    expect(screen.getByText('Expense #113 · posted')).toBeInTheDocument();
    expect(screen.getByText('4.00 EUR')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Create expense/ }),
    ).not.toBeInTheDocument();
    expect(api.getDocumentReclassify).not.toHaveBeenCalled();
    expect(api.manualClassify).not.toHaveBeenCalled();
    expect(api.resolveSupplier).not.toHaveBeenCalled();
    expect(api.completeDocument).not.toHaveBeenCalled();
    fireEvent.click(
      screen.getByRole('button', { name: 'Archive this duplicate' }),
    );
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    expect(api.completeDocument).not.toHaveBeenCalled();
  });

  it('leads with the semantic decision, keeps the raw reason as collapsed technical detail, and shows persisted facts', async () => {
    renderAt('/inbox/doc/12');
    expect(await screen.findByText('2 of 2')).toBeInTheDocument();
    // Semantic decision copy leads; the raw machine sentence is diagnostic only.
    expect(
      screen.getByRole('heading', { name: 'Review the extracted expense' }),
    ).toBeInTheDocument();
    // The raw reason lives under the collapsed "Technical details" disclosure —
    // never as the primary copy (design: raw reason is diagnostic data only).
    const details = screen.getByText('Technical details').closest('details');
    expect(details).not.toHaveAttribute('open');
    expect(details).toHaveTextContent('AI confidence 0.41 below threshold 0.8');
    // Persisted intake facts.
    expect(await screen.findByText('48.20 €')).toBeInTheDocument();
    expect(screen.getByText('01.07.2026')).toBeInTheDocument();
    expect(screen.getByText('OCR text')).toBeInTheDocument();
  });

  it('routes low_confidence to the classify sheet as the single primary', async () => {
    renderAt('/inbox/doc/12');
    fireEvent.click(
      await screen.findByRole('button', { name: 'Review extracted data' }),
    );
    expect(
      await screen.findByText('Classify', { selector: 'h2' }),
    ).toBeInTheDocument();
  });

  it('routes classification_failed to the classify sheet as the single primary', async () => {
    // Pass-2 (AI classification) failure — the file/OCR are fine, only the
    // agent classification failed; the primary action is still manual
    // classify, exactly like low_confidence/category_unresolved.
    vi.mocked(api.getNeedsTriageItems).mockResolvedValue([
      ITEM({
        reason_type: 'classification_failed',
        reason:
          'AI classification failed during enrichment (enrichment-incomplete): enrichment phase returned no reusable summary',
      }),
    ]);
    renderAt('/inbox/doc/12');
    fireEvent.click(
      await screen.findByRole('button', { name: 'Classify manually' }),
    );
    expect(
      await screen.findByText('Classify', { selector: 'h2' }),
    ).toBeInTheDocument();
  });

  it('routes a model refusal to the panel retry/archive pair — typed copy visible, one action per intent', async () => {
    // Issue #406 follow-up: the typed classification_refused reason drives
    // refusal-specific copy on the decision screen, and the operator path
    // (Retry AI once / archive) appears exactly once each — the footer
    // duplicates are hidden behind the panel's own pair.
    vi.mocked(api.getNeedsTriageItems).mockResolvedValue([
      ITEM({
        reason_type: 'classification_refused',
        reason:
          'The AI model declined to read this file, so automatic classification did not run. Retry AI classification once, or archive the file without booking if it is not a business document. Held for human review.',
      }),
    ]);
    renderAt('/inbox/doc/12');
    expect(
      await screen.findByRole('heading', {
        name: 'The AI model declined to read this file',
      }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('heading', { name: 'AI classification failed' }),
    ).not.toBeInTheDocument();
    // One Retry AI and one Archive without booking — the panel pair, with the
    // footer duplicates suppressed.
    expect(screen.getAllByRole('button', { name: 'Retry AI' })).toHaveLength(1);
    expect(
      screen.getAllByRole('button', { name: 'Archive without booking' }),
    ).toHaveLength(1);
    // Retry AI re-queues the document (the existing operator path).
    fireEvent.click(screen.getByRole('button', { name: 'Retry AI' }));
    await waitFor(() => expect(api.retryDocument).toHaveBeenCalledWith(12));
  });

  it('routes supplier_unresolved to the resolve sheet', async () => {
    vi.mocked(api.getNeedsTriageItems).mockResolvedValue([
      ITEM({
        reason_type: 'supplier_unresolved',
        reason: 'supplier not found',
      }),
    ]);
    vi.mocked(api.getPendingDraft).mockResolvedValue({
      document_id: 12,
      reason: 'supplier not found',
      kind: 'supplier_proposal',
      supplier_proposal: {
        kind: 'create',
        create_name: 'X',
        create_country: 'EE',
        create_registration_key: 'Y',
        create_email: null,
        create_phone: null,
        create_address: null,
      },
      draft: {
        category: 'fuel',
        gross_amount: 1,
        vat_amount: 0,
        currency: 'EUR',
        tax_point_date: '2026-07-01',
        supplier_invoice_number: null,
      },
    });
    renderAt('/inbox/doc/12');
    // A create-kind proposal offers reviewing/creating the supplier — the
    // primary opens the resolve sheet once the pending draft has loaded.
    fireEvent.click(
      await screen.findByRole('button', { name: 'Review and create supplier' }),
    );
    expect(
      await screen.findByText('Resolve supplier', { selector: 'h2' }),
    ).toBeInTheDocument();
  });

  it('resolves a supplier_unresolved doc whose proposal has a NULL registration key without crashing', async () => {
    // End-to-end regression for the production "reading 'trim'" crash: open the
    // real triage screen for a supplier_unresolved doc whose create proposal
    // has create_registration_key: null, open the resolve sheet, and resolve
    // via an existing supplier — the whole path must render and complete.
    vi.mocked(api.getNeedsTriageItems).mockResolvedValue([
      ITEM({
        reason_type: 'supplier_unresolved',
        reason: 'supplier not found',
      }),
      ITEM({ id: 13, filename: 'later.pdf', created_at: 200 }),
    ]);
    vi.mocked(api.getPendingDraft).mockResolvedValue({
      document_id: 12,
      reason: 'supplier not found',
      kind: 'supplier_proposal',
      supplier_proposal: {
        kind: 'create',
        create_name: 'Bolt Operations OÜ',
        create_country: 'EE',
        create_registration_key: null,
        create_email: null,
        create_phone: null,
        create_address: null,
      },
      draft: {
        category: 'transport',
        gross_amount: 1599,
        vat_amount: 288,
        currency: 'EUR',
        tax_point_date: '2026-07-08',
        supplier_invoice_number: null,
      },
    });
    vi.mocked(api.getEntities).mockResolvedValue([SUPPLIER]);
    vi.mocked(api.resolveSupplier).mockResolvedValue({
      kind: 'expense',
      document_id: 12,
      expense_id: 500,
    });
    const router = renderAt('/inbox/doc/12');
    // Open the resolve sheet from the create proposal — no crash on prefill.
    fireEvent.click(
      await screen.findByRole('button', { name: 'Review and create supplier' }),
    );
    expect(
      await screen.findByText('Resolve supplier', { selector: 'h2' }),
    ).toBeInTheDocument();
    // Resolve to an existing supplier via search and advance to the next doc.
    fireEvent.change(await screen.findByPlaceholderText(/search suppliers/i), {
      target: { value: 'circle' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Circle K Eesti AS/ }));
    await waitFor(() =>
      expect(api.resolveSupplier).toHaveBeenCalledWith(12, 3),
    );
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/inbox/doc/13'),
    );
  });

  it('turns an invalid supplier match into a direct, evidence-backed resolution', async () => {
    vi.mocked(api.getNeedsTriageItems).mockResolvedValue([
      ITEM({
        reason_type: 'supplier_unresolved',
        reason: 'match proposal references entity 705731, which does not exist',
      }),
    ]);
    vi.mocked(api.getPendingDraft).mockResolvedValue({
      document_id: 12,
      reason: 'match proposal references entity 705731, which does not exist',
      kind: 'supplier_proposal',
      supplier_proposal: {
        kind: 'invalid_match',
        observed_country: 'EE',
        observed_registration_key: 'EE102139798',
        suggested_supplier: {
          id: 37,
          name: 'Citybee Eesti OÜ',
          country: 'EE',
          registration_key: 'EE102139798',
        },
      },
      draft: {
        category: 'transport',
        gross_amount: 1599,
        vat_amount: 288,
        currency: 'EUR',
        tax_point_date: '2026-07-08',
        supplier_invoice_number: 'EECTB1805772',
      },
    });
    vi.mocked(api.resolveSupplier).mockResolvedValue({
      kind: 'expense',
      document_id: 12,
      expense_id: 500,
    });

    renderAt('/inbox/doc/12');

    expect(
      await screen.findByText('Supplier could not be confirmed'),
    ).toBeInTheDocument();
    // The server-resolved suggestion and its matching evidence lead the panel.
    expect(await screen.findByText('Citybee Eesti OÜ')).toBeInTheDocument();
    expect(screen.getByText('EE102139798')).toBeInTheDocument();
    // The stale AI entity id is NEVER surfaced as evidence — it exists only in
    // the collapsed technical reason, never in the decision panel.
    const details = screen.getByText('Technical details').closest('details');
    expect(details).not.toHaveAttribute('open');
    expect(details).toHaveTextContent(/705731/);

    fireEvent.click(
      screen.getByRole('button', {
        name: 'Use Citybee Eesti OÜ and book · −15.99 €',
      }),
    );
    await waitFor(() =>
      expect(api.resolveSupplier).toHaveBeenCalledWith(12, 37),
    );
  });

  it('archives behind a ConfirmDialog and advances to the next item', async () => {
    vi.mocked(api.completeDocument).mockResolvedValue({
      id: 12,
      status: 'processed',
    });
    const router = renderAt('/inbox/doc/12');
    fireEvent.click(
      await screen.findByRole('button', { name: 'Archive without booking' }),
    );
    fireEvent.click(
      await screen.findByRole('button', { name: 'Archive document' }),
    );
    await waitFor(() => expect(api.completeDocument).toHaveBeenCalledWith(12));
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/inbox/doc/13'),
    );
  });

  it('Retry AI re-queues the document and advances', async () => {
    vi.mocked(api.retryDocument).mockResolvedValue({ ok: true });
    const router = renderAt('/inbox/doc/12');
    fireEvent.click(await screen.findByRole('button', { name: 'Retry AI' }));
    await waitFor(() => expect(api.retryDocument).toHaveBeenCalledWith(12));
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/inbox/doc/13'),
    );
  });

  it('not_a_document leads with Archive and offers a separate destructive Delete', async () => {
    vi.mocked(api.getNeedsTriageItems).mockResolvedValue([
      ITEM({
        reason_type: 'not_a_document',
        reason: 'Not a business accounting document — …',
      }),
    ]);
    vi.mocked(api.deleteDocument).mockResolvedValue({ deleted: 12 });
    const router = renderAt('/inbox/doc/12');
    // Archive without booking is the primary action for a non-document.
    expect(
      await screen.findByRole('button', { name: 'Archive without booking' }),
    ).toBeInTheDocument();
    // Deletion is a separate destructive action behind its own confirmation.
    fireEvent.click(await screen.findByRole('button', { name: 'Delete file' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(api.deleteDocument).toHaveBeenCalledWith(12));
    await waitFor(() => expect(router.state.location.pathname).toBe('/inbox'));
  });

  it('shows the already-handled state for an id not in the queue', async () => {
    renderAt('/inbox/doc/404');
    expect(await screen.findByText('Already handled')).toBeInTheDocument();
  });

  it('offers no Delete for reasons other than not_a_document', async () => {
    renderAt('/inbox/doc/12'); // low_confidence
    await screen.findByText('2 of 2');
    expect(
      screen.queryByRole('button', { name: 'Delete file' }),
    ).not.toBeInTheDocument();
  });

  it('re-enables actions and closes the dialog after dismiss advances', async () => {
    // Auto-advance re-renders the SAME TriageDocScreen element (param-only
    // change) — screen-level busy/confirm must not brick the next document.
    vi.mocked(api.completeDocument).mockResolvedValue({
      id: 12,
      status: 'processed',
    });
    const router = renderAt('/inbox/doc/12');
    fireEvent.click(
      await screen.findByRole('button', { name: 'Archive without booking' }),
    );
    fireEvent.click(
      await screen.findByRole('button', { name: 'Archive document' }),
    );
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/inbox/doc/13'),
    );
    expect(await screen.findByText('later.pdf')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry AI' })).toBeEnabled();
    expect(
      screen.getByRole('button', { name: 'Review extracted data' }),
    ).toBeEnabled();
    expect(
      screen.getByRole('button', { name: 'Archive without booking' }),
    ).toBeEnabled();
    await waitFor(() =>
      expect(
        screen.queryByRole('button', { name: 'Archive document' }),
      ).not.toBeInTheDocument(),
    );
  });

  it('remounts the classify sheet per document — fresh fields and a live submit after advancing', async () => {
    vi.mocked(api.getEntities).mockResolvedValue([SUPPLIER]);
    // The prefilled category must be one the list offers (#260).
    vi.mocked(api.getCategories).mockResolvedValue([
      { key: 'fuel', label: 'Fuel', accountCode: '5000' },
    ]);
    vi.mocked(api.getDocumentDetails).mockImplementation((id) =>
      id === 12
        ? Promise.resolve(DETAILS(12, 4820, 867))
        : Promise.resolve(DETAILS(id, 9900, 1785)),
    );
    vi.mocked(api.manualClassify).mockResolvedValue({
      kind: 'expense',
      document_id: 12,
      expense_id: 700,
    });
    const router = renderAt('/inbox/doc/12');
    await openClassifyPickSupplierAndSubmit('48.20');
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/inbox/doc/13'),
    );
    // The location may update before React commits document 13. Do not
    // click document 12's identically named button during that transition.
    await screen.findByRole('heading', { name: /^Document later\.pdf(?:,|$)/ });
    const nextReview = await screen.findByRole('button', {
      name: 'Review extracted data',
    });
    await waitFor(() => expect(nextReview).toBeEnabled());
    // Reopen on doc 13: MUST be a fresh sheet instance — 13's prefill, no
    // stale 12 fields, and a submit button that is not stuck busy ('…').
    fireEvent.click(nextReview);
    expect(await screen.findByDisplayValue('99.00')).toBeInTheDocument();
    expect(screen.queryByDisplayValue('48.20')).not.toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Create expense · −99.00 €' }),
    ).toBeInTheDocument();
  });

  it('closes a carried-over sheet before advancing — OcrFailedSheet Retry OCR must not reopen Fix-file over the next document', async () => {
    // Regression for the sheet-carry-over hazard: runAction used to reset
    // busy/confirm but not `sheet`, so OcrFailedSheet's onRetried -> runAction
    // -> navigate path re-rendered this element for doc 13 with sheet==='ocr'
    // still set — a fresh Fix-file sheet auto-opened over the WRONG document.
    vi.mocked(api.getNeedsTriageItems).mockResolvedValue([
      ITEM({
        reason_type: 'ocr_failed',
        reason: 'OCR could not read the file',
      }),
      ITEM({
        id: 13,
        filename: 'later.pdf',
        created_at: 200,
        reason_type: 'ocr_failed',
        reason: 'OCR could not read the file',
      }),
    ]);
    vi.mocked(api.retryDocument).mockResolvedValue({ ok: true });
    const router = renderAt('/inbox/doc/12');
    fireEvent.click(
      await screen.findByRole('button', { name: 'Replace or retry file' }),
    );
    expect(
      await screen.findByText('Fix file', { selector: 'h2' }),
    ).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole('button', { name: 'Retry OCR on this file' }),
    );
    await waitFor(() => expect(api.retryDocument).toHaveBeenCalledWith(12));
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/inbox/doc/13'),
    );
    await screen.findByText('later.pdf');
    expect(
      screen.queryByText('Fix file', { selector: 'h2' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Retry OCR on this file' }),
    ).not.toBeInTheDocument();
  });

  it('navigates to the next document WHILE the inbox invalidation is still pending (no "Already handled" flash)', async () => {
    vi.mocked(api.completeDocument).mockResolvedValue({
      id: 12,
      status: 'processed',
    });
    let release!: () => void;
    vi.mocked(invalidateInbox).mockReturnValue(
      new Promise<void>((r) => (release = r)),
    );
    try {
      const router = renderAt('/inbox/doc/12');
      fireEvent.click(
        await screen.findByRole('button', { name: 'Archive without booking' }),
      );
      fireEvent.click(
        await screen.findByRole('button', { name: 'Archive document' }),
      );
      await waitFor(() =>
        expect(router.state.location.pathname).not.toBe('/inbox/doc/12'),
      );
      expect(router.state.location.pathname).toBe('/inbox/doc/13');
    } finally {
      // Always release, even if an assertion above throws — otherwise the
      // never-resolved invalidateInbox promise leaks into later tests.
      release();
    }
  });

  it('unknown outcome stays on the document and reopening gets a fresh, non-busy sheet', async () => {
    vi.mocked(api.getEntities).mockResolvedValue([SUPPLIER]);
    // The prefilled category must be one the list offers (#260).
    vi.mocked(api.getCategories).mockResolvedValue([
      { key: 'fuel', label: 'Fuel', accountCode: '5000' },
    ]);
    vi.mocked(api.manualClassify).mockResolvedValue({
      kind: 'unknown',
      document_id: 12,
      reason: 'could not book',
    });
    const router = renderAt('/inbox/doc/12');
    await openClassifyPickSupplierAndSubmit('48.20');
    // Still unresolved: the operator stays here.
    expect(router.state.location.pathname).toBe('/inbox/doc/12');
    // Reopen to retry — same doc, so only a key nonce can remount the sheet
    // whose success path deliberately left busy=true.
    fireEvent.click(
      await screen.findByRole('button', { name: 'Review extracted data' }),
    );
    expect(await screen.findByDisplayValue('48.20')).toBeInTheDocument();
    expect(
      await screen.findByRole('button', {
        name: 'Create expense · −48.20 €',
      }),
    ).toBeInTheDocument();
  });

  describe('processing context (issue #253)', () => {
    const TRIAGE_RUN = (...ids: number[]): QueueRun => ({
      seg: 'triage',
      members: ids.map((id) => `/inbox/doc/${id}`),
    });
    const runOf = (router: ReturnType<typeof renderAt>) =>
      (router.state.location.state as { hbkRun?: unknown } | null)?.hbkRun;

    async function archive() {
      fireEvent.click(
        await screen.findByRole('button', { name: 'Archive without booking' }),
      );
      fireEvent.click(
        await screen.findByRole('button', { name: 'Archive document' }),
      );
      await waitFor(() =>
        expect(api.completeDocument).toHaveBeenCalledWith(12),
      );
    }

    beforeEach(() => {
      vi.mocked(api.completeDocument).mockResolvedValue({
        id: 12,
        status: 'processed',
      });
    });

    it('deep link is a single item: no queue count, and a decision never advances into the queue', async () => {
      const router = renderAt('/inbox/doc/12', null);
      expect(
        await screen.findByText('Single item · returns to Inbox'),
      ).toBeInTheDocument();
      expect(screen.getByText('‹ Back').parentElement).toHaveTextContent(
        /^‹ BackDocument$/,
      );
      expect(screen.queryByText(/\d+ of \d+/)).not.toBeInTheDocument();
      await archive();
      await waitFor(() =>
        expect(router.state.location.pathname).toBe('/inbox'),
      );
    });

    it('a run from a non-first row advances within the run and carries it without the decided item', async () => {
      vi.mocked(api.getNeedsTriageItems).mockResolvedValue([
        ITEM({ id: 11, filename: 'first.pdf', created_at: 50 }),
        ITEM(),
        ITEM({ id: 13, filename: 'later.pdf', created_at: 200 }),
      ]);
      const router = renderAt('/inbox/doc/12', TRIAGE_RUN(11, 12, 13));
      expect(
        await screen.findByText('Triage queue · next item follows'),
      ).toBeInTheDocument();
      expect(screen.getByText('2 of 3')).toBeInTheDocument();
      await archive();
      await waitFor(() =>
        expect(router.state.location.pathname).toBe('/inbox/doc/13'),
      );
      expect(runOf(router)).toEqual(TRIAGE_RUN(11, 13));
    });

    it('a task that arrived after the snapshot joins neither the count nor the next action', async () => {
      vi.mocked(api.getNeedsTriageItems).mockResolvedValue([
        ITEM(),
        ITEM({ id: 13, filename: 'later.pdf', created_at: 200 }),
        ITEM({ id: 14, filename: 'new.pdf', created_at: 900 }),
      ]);
      const router = renderAt('/inbox/doc/13', TRIAGE_RUN(12, 13));
      expect(await screen.findByText('2 of 2')).toBeInTheDocument();
      expect(
        screen.getByText('Triage queue · next item follows'),
      ).toBeInTheDocument();
      vi.mocked(api.completeDocument).mockResolvedValue({
        id: 13,
        status: 'processed',
      });
      fireEvent.click(
        await screen.findByRole('button', { name: 'Archive without booking' }),
      );
      fireEvent.click(
        await screen.findByRole('button', { name: 'Archive document' }),
      );
      // The previous run member — never the newer doc 14.
      await waitFor(() =>
        expect(router.state.location.pathname).toBe('/inbox/doc/12'),
      );
    });

    it('a live reorder keeps the snapshot order for the next action', async () => {
      // Live (newest first): 13, 14, 12. Snapshot: 12, 13, 14.
      vi.mocked(api.getNeedsTriageItems).mockResolvedValue([
        ITEM(),
        ITEM({ id: 13, filename: 'later.pdf', created_at: 300 }),
        ITEM({ id: 14, filename: 'mid.pdf', created_at: 200 }),
      ]);
      const router = renderAt('/inbox/doc/12', TRIAGE_RUN(12, 13, 14));
      expect(await screen.findByText('1 of 3')).toBeInTheDocument();
      await archive();
      await waitFor(() =>
        expect(router.state.location.pathname).toBe('/inbox/doc/13'),
      );
    });

    it('members handled elsewhere drop out: the last live member returns to its segment', async () => {
      vi.mocked(api.getNeedsTriageItems).mockResolvedValue([ITEM()]);
      const router = renderAt('/inbox/doc/12', TRIAGE_RUN(12, 13));
      expect(await screen.findByText('1 of 1')).toBeInTheDocument();
      expect(
        screen.getByText('Triage queue · returns to Triage'),
      ).toBeInTheDocument();
      await archive();
      await waitFor(() =>
        expect(
          router.state.location.pathname + router.state.location.search,
        ).toBe('/inbox?seg=triage'),
      );
    });

    it.each([
      ['failing', () => Promise.reject(new Error('approvals down'))],
      ['loading', () => new Promise<never>(() => undefined)],
    ])(
      'a triage run ignores the unrelated approvals list while it is %s',
      async (_, approvals) => {
        vi.mocked(api.getPendingApprovals).mockImplementation(approvals);
        const router = renderAt('/inbox/doc/12', TRIAGE_RUN(12, 13));
        expect(await screen.findByText('1 of 2')).toBeInTheDocument();
        await archive();
        await waitFor(() =>
          expect(router.state.location.pathname).toBe('/inbox/doc/13'),
        );
      },
    );

    it('an "all" run cannot be evaluated without the approvals list: no count, returns instead of guessing', async () => {
      vi.mocked(api.getPendingApprovals).mockRejectedValue(
        new Error('approvals down'),
      );
      const router = renderAt('/inbox/doc/12', {
        seg: 'all',
        members: ['/inbox/doc/12', '/inbox/approval/7', '/inbox/doc/13'],
      });
      expect(
        await screen.findByText('Inbox queue · returns to Inbox'),
      ).toBeInTheDocument();
      expect(screen.queryByText(/\d+ of \d+/)).not.toBeInTheDocument();
      await archive();
      await waitFor(() =>
        expect(router.state.location.pathname).toBe('/inbox'),
      );
    });

    it('malformed run state is a single item', async () => {
      const router = createMemoryRouter(
        [
          { path: '/inbox', element: <p>queue</p> },
          { path: '/inbox/doc/:id', element: <TriageDocScreen /> },
        ],
        {
          initialEntries: [
            {
              pathname: '/inbox/doc/12',
              // An approval in a triage run.
              state: {
                hbkRun: {
                  seg: 'triage',
                  members: ['/inbox/doc/12', '/inbox/approval/13'],
                },
              },
            },
          ],
        },
      );
      render(
        <QueryClientProvider
          client={
            new QueryClient({ defaultOptions: { queries: { retry: false } } })
          }
        >
          <UnsavedChangesProvider onUnauthorized={() => undefined}>
            <RouterProvider router={router} />
          </UnsavedChangesProvider>
        </QueryClientProvider>,
      );
      expect(
        await screen.findByText('Single item · returns to Inbox'),
      ).toBeInTheDocument();
      expect(screen.queryByText(/\d+ of \d+/)).not.toBeInTheDocument();
    });

    it("an item gone from a run points header Back and the empty state at the run's segment", async () => {
      renderAt('/inbox/doc/404', TRIAGE_RUN(404, 12));
      expect(await screen.findByText('Already handled')).toBeInTheDocument();
      expect(
        screen.getByRole('link', { name: /back to inbox/i }),
      ).toHaveAttribute('href', '/inbox?seg=triage');
      expect(screen.getByRole('link', { name: '‹ Back' })).toHaveAttribute(
        'href',
        '/inbox?seg=triage',
      );
    });
  });
});
