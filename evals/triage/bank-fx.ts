/** Live #403 probe of the actual bank-mapping workflow; no statement is saved. */
import { writeFileSync } from 'node:fs';
import { MastraService } from '../../packages/server/src/ai/mastra.service';
import { buildBankIngestionWorkflow } from '../../packages/server/src/bank/bank-ingestion.workflow';
import { createStatementSchema } from '../../packages/server/src/bank/bank-statement.types';
import { paidDkkPurchases } from '../../packages/server/test/settlement-fx/fixtures';

export async function runBankFxEval(factory: MastraService, model: string) {
  const header = 'Date,Amount,Currency,Merchant,Reference,Description';
  const rows = paidDkkPurchases.map((p, i) => {
    const description =
      `Original amount DKK ${(Math.abs(p.source) / 100).toFixed(2)}; conversion fee EUR ${(p.fee / 100).toFixed(2)}` +
      (p.rate === null ? '' : `; bank rate ${p.rate} EUR/DKK`) +
      (p.referenceRate === null
        ? ''
        : `; ECB reference rate ${p.referenceRate} EUR/DKK`);
    return `${p.date},${(p.debit / 100).toFixed(2)},EUR,${p.merchant},FX-403-${i},"${description}"`;
  });
  const workflow = buildBankIngestionWorkflow(
    await factory.buildBankMappingAgent(),
  );
  const started = Date.now();
  const result = await (
    await workflow.createRun()
  ).start({
    inputData: {
      accountHint: 'BANK_EUR',
      csvText: [header, ...rows].join('\n'),
    },
  });
  const errors: string[] = [];
  if (result.status !== 'success') {
    errors.push(`workflow status: ${result.status}`);
  } else {
    const statement = createStatementSchema.parse(result.result.input);
    if (statement.transactions.length !== 4)
      errors.push('expected four separate purchases');
    for (const [index, expected] of paidDkkPurchases.entries()) {
      const transaction = statement.transactions[index];
      if (!transaction) {
        errors.push(`row ${index}: missing`);
        continue;
      }
      if (
        transaction.amount !== expected.debit ||
        transaction.currency !== 'EUR'
      )
        errors.push(`row ${index}: wrong bank debit`);
      if (
        // #412 keeps the original amount as printed, unsigned.
        transaction.source_amount !== Math.abs(expected.source) ||
        transaction.source_currency !== 'DKK'
      )
        errors.push(`row ${index}: missing/wrong original DKK`);
      // A rate the bank does not print stays null: absent evidence, not derived.
      if (
        expected.rate === null
          ? transaction.fx_rate != null
          : transaction.fx_rate == null ||
            Math.abs(transaction.fx_rate - expected.rate) > 1e-10
      )
        errors.push(`row ${index}: missing/wrong bank rate`);
      // The fee is a separate fact; the principal is the debit without it.
      if (transaction.conversion_fee !== expected.fee)
        errors.push(`row ${index}: missing/wrong separate fee`);
      else if (
        Math.abs(transaction.amount) - expected.fee !==
        expected.principal
      )
        errors.push(`row ${index}: missing/wrong principal`);
    }
  }
  const report = {
    model,
    suite: 'bank-fx',
    synthetic: true,
    elapsedMs: Date.now() - started,
    errors,
    result,
  };
  if (process.env.EVAL_REPORT)
    writeFileSync(process.env.EVAL_REPORT, JSON.stringify(report, null, 2));
  console.log(
    `${errors.length ? 'FAIL' : 'PASS'} fx403-bank-mapping (${report.elapsedMs}ms): ${errors.join('; ')}`,
  );
  process.exitCode = errors.length ? 1 : 0;
}
