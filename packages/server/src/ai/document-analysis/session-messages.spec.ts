import {
  documentMessage,
  rejectionMessage,
  analysisSystemPrompt,
  AnalysisOrgIdentity,
  assistantTurn,
  classificationStep,
  EXTRACTION_STEP,
  pagesMessage,
  SessionContentPart,
  TRIAGE_STEP,
} from './session-messages';
import { documentClassEnum } from './analysis-output';

const org = (p: Partial<AnalysisOrgIdentity> = {}): AnalysisOrgIdentity => ({
  name: null,
  vatNumber: null,
  registrationNumber: null,
  iban: null,
  ...p,
});

describe('analysisSystemPrompt', () => {
  it('keeps the operator instruction first and states our identity', () => {
    const prompt = analysisSystemPrompt(
      'INSTR',
      org({
        name: 'Acme OÜ',
        vatNumber: 'EE1',
        registrationNumber: '123',
        iban: 'EE00',
      }),
    );

    expect(prompt.startsWith('INSTR')).toBe(true);
    expect(prompt).toContain('Acme OÜ');
    expect(prompt).toContain('EE1');
    expect(prompt).toContain('123');
    expect(prompt).toContain('EE00');
  });

  it('marks missing identity fields as unknown', () => {
    const prompt = analysisSystemPrompt('INSTR', org());

    expect(prompt).toContain('unknown');
    expect(prompt).not.toContain('null');
  });

  it('is byte-stable: the same installation sends the same bytes', () => {
    expect(analysisSystemPrompt('INSTR', org({ name: 'Acme OÜ' }))).toBe(
      analysisSystemPrompt('INSTR', org({ name: 'Acme OÜ' })),
    );
  });
});

describe('pagesMessage', () => {
  const content = (): SessionContentPart[] =>
    pagesMessage([
      { buffer: Buffer.from('a'), mimeType: 'image/png' },
      { buffer: Buffer.from('b'), mimeType: 'image/jpeg' },
    ]).content as SessionContentPart[];

  it('is one user message carrying the page images in order', () => {
    const message = pagesMessage([
      { buffer: Buffer.from('a'), mimeType: 'image/png' },
    ]);

    expect(message.role).toBe('user');
  });

  it('introduces the pages with their count and then sends each page', () => {
    const parts = content();
    const intro = parts[0] as Extract<SessionContentPart, { type: 'text' }>;

    expect(parts).toHaveLength(3);
    expect(intro.type).toBe('text');
    expect(intro.text).toContain('2 page');
    expect(parts[1]).toEqual({
      type: 'image',
      image: Buffer.from('a').toString('base64'),
      mimeType: 'image/png',
    });
    expect(parts[2]).toEqual({
      type: 'image',
      image: Buffer.from('b').toString('base64'),
      mimeType: 'image/jpeg',
    });
  });
});

describe('classificationStep', () => {
  it("states the application's decisions and asks only for judgement", () => {
    const step = classificationStep({
      kind: 'new_expense',
      direction: 'incoming',
      supplier: { name: 'OpenAI Ireland', country: 'IE' },
      pastCategories: [{ category: 'software', count: 3 }],
    });

    expect(step).toContain('"kind":"new_expense"');
    expect(step).toContain('"matched_supplier":{"name":"OpenAI Ireland"');
    expect(step).toContain('{"category":"software","count":3}');
    expect(step).toContain('from CATEGORIES');
    expect(step).not.toMatch(/gross_amount|supplier_proposal/);
  });
});

describe('analysisSystemPrompt categories', () => {
  it('lists the categories once, in the cached system prompt', () => {
    const prompt = analysisSystemPrompt(
      'Read documents.',
      { name: 'Org', vatNumber: null, registrationNumber: null, iban: null },
      [
        { key: 'software', label: 'Software' },
        { key: 'meals', label: 'Meals' },
      ],
    );
    expect(prompt).toContain(
      'CATEGORIES (expense categories, key: label): software: Software; meals: Meals.',
    );
  });
});

describe('assistantTurn', () => {
  it('records the raw answer text when the model produced any', () => {
    expect(assistantTurn({ text: '{"k":1}' })).toEqual({
      role: 'assistant',
      content: '{"k":1}',
    });
  });

  it('falls back to the parsed object when the text is empty', () => {
    expect(assistantTurn({ text: '', object: { k: 2 } })).toEqual({
      role: 'assistant',
      content: '{"k":2}',
    });
  });

  it('records null when there is neither text nor object', () => {
    expect(assistantTurn({})).toEqual({ role: 'assistant', content: 'null' });
  });
});

describe('step prompts', () => {
  it.each(documentClassEnum.options)(
    'the triage step names the %s class',
    (documentClass) => {
      expect(TRIAGE_STEP).toContain(documentClass);
    },
  );

  it('delegates the extraction step and the class rule list to the triage step', () => {
    // The extraction step runs *after* the triage step in the same
    // conversation, so it refers back to it instead of repeating the classes.
    expect(EXTRACTION_STEP).toContain('as in the triage step');
    expect(EXTRACTION_STEP).not.toContain('not_business');
  });
});

describe('documentMessage', () => {
  it('sends a born-digital PDF as text, with its page count and separator', () => {
    const message = documentMessage({
      kind: 'text',
      text: 'Invoice 1\n\n---\n\nTerms',
      pageCount: 2,
    });
    expect(message.role).toBe('user');
    expect(typeof message.content).toBe('string');
    expect(message.content).toContain('2-page PDF');
    expect(message.content).toContain('a line with ---');
    expect(message.content).toMatch(/Invoice 1\n\n---\n\nTerms$/);
  });

  it('sends page images exactly as pagesMessage does', () => {
    const pages = [
      { buffer: Buffer.from('x'), mimeType: 'image/png' as const },
    ];
    expect(documentMessage({ kind: 'images', pages })).toEqual(
      pagesMessage(pages),
    );
  });
});

describe('rejectionMessage', () => {
  it('names the reason and asks for the whole answer again', () => {
    const text = rejectionMessage(
      'supplier_proposal.create_country: expected string',
    );
    expect(text).toContain('supplier_proposal.create_country');
    expect(text).toContain('complete corrected JSON');
  });
});
