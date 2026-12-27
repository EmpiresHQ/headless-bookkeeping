/** Real-document triage eval: the production server end to end, on a private corpus.
 *
 * The corpus (documents + expected values taken from posted expenses) holds real
 * financial data and lives OUTSIDE this public repository. Only send it to our
 * own LLM. Stdout carries document ids and field names; extracted values go to
 * `<corpus>/runs/<name>.json` and nowhere else.
 *
 * Runs inside the production image, see README.md. Needs EVAL_BASE_URL,
 * EVAL_MODEL, OPENAI_API_KEY; EVAL_CASES=1,2 narrows the run.
 */
import { spawn, execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { basename } from 'node:path';

const CORPUS = process.env.CORPUS ?? '/corpus';
const { EVAL_BASE_URL, EVAL_MODEL, OPENAI_API_KEY } = process.env;
if (!EVAL_BASE_URL || !EVAL_MODEL || !OPENAI_API_KEY)
  throw new Error('Set EVAL_BASE_URL, EVAL_MODEL, OPENAI_API_KEY');

const read = (name) => JSON.parse(readFileSync(`${CORPUS}/${name}`, 'utf8'));
const selected = process.env.EVAL_CASES?.split(',').map(Number);
const cases = read('manifest.json').filter(
  (c) => !selected || selected.includes(c.doc),
);
const seed = read('seed.json');

const DATA_DIR = '/tmp/data';
const PORT = 3999;
const api = `http://127.0.0.1:${PORT}/api`;
const env = { ...process.env, DATA_DIR, PORT: String(PORT) };
rmSync(DATA_DIR, { recursive: true, force: true });
mkdirSync(DATA_DIR, { recursive: true });
mkdirSync(`${CORPUS}/runs`, { recursive: true, mode: 0o700 });

// Minting a token also runs the migrations on the empty database.
const token = execFileSync(
  'node',
  ['packages/server/dist/cli.js', 'token', 'create'],
  { env, encoding: 'utf8' },
).trim();

const db = new DatabaseSync(`${DATA_DIR}/app.sqlite`);
db.exec('PRAGMA busy_timeout = 10000');
// The organisation and the known suppliers, but no expense history: the books
// would otherwise hand the model the answers.
db.exec('PRAGMA foreign_keys = OFF');
for (const [table, rows] of Object.entries(seed)) {
  db.exec(`DELETE FROM ${table}`);
  for (const row of rows) {
    const columns = Object.keys(row);
    db.prepare(
      `INSERT INTO ${table} (${columns}) VALUES (${columns.map(() => '?')})`,
    ).run(...Object.values(row));
  }
}
const setting = db.prepare(
  `INSERT OR REPLACE INTO setting (key, value, updated_at) VALUES (?, ?, unixepoch())`,
);
setting.run('ai_base_url', EVAL_BASE_URL);
setting.run('ai_api_key', OPENAI_API_KEY);
setting.run('ai_model', `openai/${EVAL_MODEL}`);
setting.run('ai_model.ocr', process.env.EVAL_OCR_MODEL ?? 'openai/ocr');

const log = [];
const server = spawn('node', ['packages/server/dist/main.js'], { env });
server.stdout.on('data', (d) => log.push(d));
server.stderr.on('data', (d) => log.push(d));
const saveLog = () =>
  writeFileSync(`${CORPUS}/runs/server.log`, Buffer.concat(log), {
    mode: 0o600,
  });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const auth = { Authorization: `Bearer ${token}` };
for (let i = 0; ; i++) {
  if (await fetch(`${api}/health`).catch(() => null)) break;
  if (i > 60) {
    saveLog();
    throw new Error('Server did not start, see runs/server.log');
  }
  await sleep(1000);
}

const MIME = {
  pdf: 'application/pdf',
  jpg: 'image/jpeg',
  png: 'image/png',
  heic: 'image/heic',
  eml: 'application/octet-stream',
};
const norm = (v) => (v ?? '').toString().replace(/\s+/g, '').toLowerCase();

function score(expected, got) {
  return {
    supplier: got.supplier_id === expected.supplier_id,
    category: got.category === expected.category,
    gross: got.gross_amount === expected.gross,
    vat: got.vat_amount === expected.vat,
    currency: got.currency === expected.currency,
    date: got.tax_point_date === expected.date,
    number: norm(got.supplier_invoice_number) === norm(expected.number),
  };
}

const results = [];
const name = process.env.EVAL_RUN ?? new Date().toISOString().slice(0, 16);
try {
  for (const test of cases) {
    const started = Date.now();
    const form = new FormData();
    const extension = test.file.split('.').pop();
    form.append(
      'file',
      new Blob([readFileSync(`${CORPUS}/${test.file}`)], {
        type: MIME[extension],
      }),
      basename(test.file),
    );
    const upload = await fetch(`${api}/documents`, {
      method: 'POST',
      headers: auth,
      body: form,
    });
    if (!upload.ok) throw new Error(`Upload of ${test.doc}: ${upload.status}`);
    const { document } = await upload.json();
    // Upload does not wake the worker; an explicit triage call runs it now.
    // fetch gives up after five minutes; the server keeps working, so wait for
    // it below instead of letting the next document overlap this one.
    const response = await fetch(`${api}/documents/${document.id}/triage`, {
      method: 'POST',
      headers: auth,
    }).catch(() => null);
    const outcome = await response?.json().catch(() => null);
    const busy = db.prepare(
      'SELECT 1 FROM document WHERE id = ? AND processing_since IS NOT NULL',
    );
    while (busy.get(document.id) && Date.now() - started < 900_000)
      await sleep(5000);
    const expense = db
      .prepare('SELECT * FROM expense WHERE document_id = ?')
      .get(document.id);
    const stored = db
      .prepare(
        'SELECT status, pending_triage_result, classification_snapshot FROM document WHERE id = ?',
      )
      .get(document.id);
    const fields = expense ? score(test, expense) : null;
    const kind = expense ? 'expense' : (outcome?.kind ?? `http-${response?.status ?? 'timeout'}`);
    const wrong = fields
      ? Object.keys(fields).filter((key) => !fields[key])
      : [];
    const seconds = Math.round((Date.now() - started) / 1000);
    console.log(
      `${fields && !wrong.length ? 'PASS' : 'FAIL'} ${test.doc} ${extension} ${kind} ${seconds}s ${wrong.join(',')}`,
    );
    results.push({
      doc: test.doc,
      extension,
      kind,
      seconds,
      fields,
      expected: test,
      outcome,
      expense,
      stored,
    });
    writeFileSync(
      `${CORPUS}/runs/${name}.json`,
      JSON.stringify(results, null, 2),
      { mode: 0o600 },
    );
  }
} finally {
  server.kill();
  saveLog();
}

const drafted = results.filter((r) => r.fields);
console.log(`\ndrafted as expense: ${drafted.length}/${results.length}`);
for (const key of Object.keys(drafted[0]?.fields ?? {}))
  console.log(
    `  ${key}: ${drafted.filter((r) => r.fields[key]).length}/${drafted.length}`,
  );
console.log(
  `all fields right: ${drafted.filter((r) => Object.values(r.fields).every(Boolean)).length}/${results.length}`,
);
