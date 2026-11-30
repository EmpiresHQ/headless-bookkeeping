#!/usr/bin/env python3
"""Read HBK through its CLI; export only display fields, never credentials or source files."""
import json, subprocess, pathlib, datetime

def read(*args):
    return json.loads(subprocess.check_output(['hbk', *args]))

previous_path=pathlib.Path(__file__).with_name('snapshot.js')
previous=json.loads(previous_path.read_text().removeprefix('window.HBK_SNAPSHOT = ').rstrip(';\n')) if previous_path.exists() else {}

org=read('organization','get-organization')
entity_rows=read('entities','list')['entities']
entities={x['id']:x['name'] for x in entity_rows}
expenses=read('expenses','get-expenses')['expenses']
sales=read('sales-invoices','get-invoices')['invoices']
statements=read('bank','list-statements')
transactions={}; reconciliation={}
for statement in statements:
    for t in read('bank','list-transactions',str(statement['id'])): transactions[t['id']]=t
    for r in read('reconciliation','get-statement-reconciliation',str(statement['id'])): reconciliation[r['bankTransactionId']]=r

def record(x,kind):
    return dict(counterpartyId=x.get('supplier_id',x.get('customer_id')),id=('p' if kind=='purchase' else 's')+str(x['id']),name=entities.get(x.get('supplier_id',x.get('customer_id')),'Не указан'),amount=x.get('effective_gross_amount',x['gross_amount'])/100,currency=x['currency'],date=x['tax_point_date'],status=x['status'],doc=bool(x.get('document_id')),category=x.get('category','Продажа услуг'),reconciled=x.get('reconciled',False),type=kind)

snapshot=dict(counterparties=[{k:x.get(k) for k in ['id','name','role','country']} for x in entity_rows],capturedAt=datetime.datetime.now(datetime.timezone.utc).isoformat(),organization=org['name'],currency=org['base_currency'],records=[record(x,'purchase') for x in expenses if not x.get('cancelled') and x['status']!='reversed']+[record(x,'sale') for x in sales if x['status']!='reversed'],bankThrough=max(s['end_date'] for s in statements),bank=[dict(id='t'+str(t['id']),name=t.get('counterparty_descriptor') or 'Банковская операция',date=t['transaction_date'],amount=t['amount']/100,currency=t['currency'],status=reconciliation.get(t['id'],{}).get('reconStatus','unknown'),remaining=reconciliation.get(t['id'],{}).get('remaining'),type='bank') for t in transactions.values()],approvals=[dict(id=x['id'],record=('p' if x['object_type']=='expense' else 's')+str(x['object_id'])) for x in read('admin','get-pending-approvals')],findings=[dict(id=x['id'],kind=x['finding_type'],reason=x.get('reason_type'),severity=x['severity']) for x in read('admin','get-open-findings')],periods=[dict(name=x['name'],status=x['status']) for x in read('reporting-periods','list')['reportingPeriods']])
snapshot['voucherSourceHistory']=previous.get('voucherSourceHistory',[])
for old in previous.get('voucherObjects',[]):
 if old.get('voucherId') and not any(h['record']==old['id'] and h['voucherId']==old['voucherId'] for h in snapshot['voucherSourceHistory']):snapshot['voucherSourceHistory'].append(dict(record=old['id'],voucherId=old['voucherId'],observedAt=previous.get('voucherCapturedAt',previous['capturedAt'])))
# Do not export tax IDs, IBANs, invoice numbers, raw descriptions, filenames, documents or credentials.
p=pathlib.Path(__file__).with_name('snapshot.js')
p.write_text('window.HBK_SNAPSHOT = '+json.dumps(snapshot,ensure_ascii=False)+';\n')
p.chmod(0o600)
print(json.dumps(dict(records=len(snapshot['records']),transactions=len(snapshot['bank']),approvals=len(snapshot['approvals']),findings=len(snapshot['findings']))))
