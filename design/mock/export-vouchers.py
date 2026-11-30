#!/usr/bin/env python3
"""Read voucher work-screen facts through hbk; augment the existing approved snapshot."""
import concurrent.futures,datetime,json,pathlib,subprocess
root=pathlib.Path(__file__).parent
p=root/'snapshot.js';snapshot=json.loads(p.read_text().removeprefix('window.HBK_SNAPSHOT = ').rstrip(';\n'))
def read(*args):return json.loads(subprocess.check_output(['hbk',*args]))
accounts={a['id']:a for a in read('accounts','get-accounts')['accounts']}
snapshot['accounts']=[dict(code=a['code'],name=a['name']) for a in accounts.values()]
entities={e['id']:e['name'] for e in read('entities','list')['entities']}
objects={}
for kind,group,key,prefix in [('purchase','expenses','expenses','p'),('sale','sales-invoices','invoices','s')]:
 rows=read(group,'get-expenses' if kind=='purchase' else 'get-invoices')[key]
 for r in rows:
  obj=dict(counterpartyId=r.get('supplier_id',r.get('customer_id')),id=prefix+str(r['id']),name=entities.get(r.get('supplier_id',r.get('customer_id')),'Не указан'),type=kind,voucherId=r.get('voucher_id'),status=r['status'],amount=r.get('effective_gross_amount',r['gross_amount'])/100,vat=r['vat_amount']/100,currency=r['currency'],category=r.get('category'),date=r['tax_point_date'],invoiceNumber=r.get('supplier_invoice_number',r.get('invoice_number')))
  objects[obj['id']]=obj
snapshot.setdefault('voucherSourceHistory',[])
for old in snapshot.get('voucherObjects',[]):
 if old.get('voucherId') and not any(h['record']==old['id'] and h['voucherId']==old['voucherId'] for h in snapshot['voucherSourceHistory']):snapshot['voucherSourceHistory'].append(dict(record=old['id'],voucherId=old['voucherId'],observedAt=snapshot.get('voucherCapturedAt',snapshot['capturedAt'])))
for record in snapshot['records']:
 obj=objects.get(record['id'])
 if obj:record.update({k:obj[k] for k in ['counterpartyId','voucherId','vat','status','amount','currency','date','category']})
headers=read('vouchers','get-vouchers')['vouchers']
def fetch(v):
 d=read('vouchers','get-voucher',str(v['id']))
 return dict(id=d['id'],number=d['voucher_number'],date=d['tax_point_date'],postedAt=d['posted_at'],reversesId=d.get('reverses_id'),correctsType=d.get('corrects_object_type'),correctsId=d.get('corrects_object_id'),reason=d.get('reason'),lines=[dict(account=accounts[l['account_id']]['code'],accountName=accounts[l['account_id']]['name'],amount=l['amount'],currency=l['currency'],baseAmount=l['base_amount'],debit=bool(l['is_debit']),vatCode=l.get('vat_code'),fxRate=l.get('fx_rate')) for l in d['lines']])
with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:snapshot['vouchers']=list(pool.map(fetch,headers))
snapshot['voucherObjects']=list(objects.values());snapshot['voucherCapturedAt']=datetime.datetime.now(datetime.timezone.utc).isoformat()
p.write_text('window.HBK_SNAPSHOT = '+json.dumps(snapshot,ensure_ascii=False)+';\n')
print('Exported',len(snapshot['vouchers']),'vouchers; lines',sum(len(v['lines']) for v in snapshot['vouchers']))
