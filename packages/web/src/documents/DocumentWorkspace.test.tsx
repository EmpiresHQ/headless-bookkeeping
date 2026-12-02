import { useState } from 'react';
import userEvent from '@testing-library/user-event';
import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AmountText } from '../ui/AmountText';
import { DocumentWorkspace } from './DocumentWorkspace';

// The real pane owns pdf.js, blob URLs and its own cache: this test is about
// WHEN the workspace mounts it, not how it renders bytes.
vi.mock('../inbox/DocumentSourcePane', () => ({
  DocumentSourcePane: ({
    documentId,
    active,
  }: {
    documentId: number;
    active: boolean;
  }) => (
    <div
      data-testid="source-pane"
      data-document={documentId}
      data-active={String(active)}
    />
  ),
}));

const facts = <div>Facts row</div>;

function stubWide(wide: boolean) {
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({
      matches: wide,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('DocumentWorkspace', () => {
  it('mounts the source beside the facts on a desktop layout', () => {
    stubWide(true);
    render(
      <DocumentWorkspace
        title="AS Merko Ehitus · rent"
        status="posted"
        amount={<AmountText cents={-65000} />}
        facts={facts}
        sourceDocumentId={90}
      />,
    );
    expect(screen.getByText('Facts row')).toBeInTheDocument();
    expect(screen.getByTestId('source-pane')).toHaveAttribute(
      'data-active',
      'true',
    );
    // Desktop has no switch: both panes are on screen at once.
    expect(screen.queryByRole('radio', { name: 'Source' })).toBeNull();
  });

  it('does not mount or fetch the source while it is hidden on a phone', () => {
    stubWide(false);
    render(
      <DocumentWorkspace
        title="AS Merko Ehitus · rent"
        status="posted"
        amount={<AmountText cents={-65000} />}
        facts={facts}
        sourceDocumentId={90}
      />,
    );
    expect(screen.getByText('Facts row')).toBeInTheDocument();
    expect(screen.queryByTestId('source-pane')).toBeNull();
  });

  it('preserves entry state when the operator checks the source on a phone', async () => {
    stubWide(false);
    function Entries() {
      const [projected, setProjected] = useState(false);
      return (
        <button onClick={() => setProjected(true)}>
          {projected ? 'Saved projection' : 'Preview entries'}
        </button>
      );
    }
    render(
      <DocumentWorkspace
        title="Purchase"
        status="draft"
        amount="124 EUR"
        facts={facts}
        entries={<Entries />}
        sourceDocumentId={90}
      />,
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Preview entries' }));
    await user.click(screen.getByRole('radio', { name: 'Source' }));
    expect(screen.getByText('Saved projection')).not.toBeVisible();
    expect(screen.getByTestId('source-pane')).toBeVisible();
    await user.click(screen.getByRole('radio', { name: 'Facts' }));
    expect(
      screen.getByRole('button', { name: 'Saved projection' }),
    ).toBeVisible();
    expect(screen.queryByTestId('source-pane')).toBeNull();
  });

  it('never hides the facts on a document without a source', () => {
    stubWide(false);
    render(
      <DocumentWorkspace
        title="Studio Forma · services"
        status="draft"
        amount={<AmountText cents={-5000} />}
        facts={facts}
        sourceDocumentId={null}
      />,
    );
    expect(screen.getByText('Facts row')).toBeInTheDocument();
    expect(screen.queryByRole('radio', { name: 'Source' })).toBeNull();
  });

  it('keeps a very large amount exact and wraps it instead of overflowing', () => {
    stubWide(false);
    render(
      <DocumentWorkspace
        title="Large invoice"
        status="posted"
        amount={<AmountText cents={12345678901234} currency="EUR" />}
        facts={facts}
        sourceDocumentId={null}
      />,
    );
    const amount = screen.getByText('123456789012.34 €');
    expect(amount).toBeInTheDocument();
    // Wrapping is allowed, rounding is not: the figures are the stored ones.
    expect(amount.closest('div')).toHaveClass('[overflow-wrap:anywhere]');
  });
});
