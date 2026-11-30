#!/usr/bin/env python3
"""Read cached OCR supplier proposals only; never rerun classification or create entities."""
import concurrent.futures,json,pathlib,subprocess
root=pathlib.Path(__file__).parent;p=root/'snapshot.js';s=json.loads(p.read_text().removeprefix('window.HBK_SNAPSHOT = ').rstrip(';\n'))
def read(*args):return json.loads(subprocess.check_output(['hbk',*args], timeout=90, stderr=subprocess.DEVNULL))
lookup={}
for prefix,group,command,key in [('p','expenses','get-expenses','expenses'),('s','sales-invoices','get-invoices','invoices')]:
 for r in read(group,command)[key]:lookup[prefix+str(r['id'])]=r.get('document_id')
def fetch(r):
 doc=lookup.get(r['id'])
 if not doc:return r
 try:
  details=read('triage','document-details',str(doc));classification=details.get('classification') or {};supplier=classification.get('extracted_supplier') if classification.get('ok') else None
  # Supplier proposals cannot be reused as customers on outgoing invoices.
  r['counterpartyOcr']=dict(documentId=doc,available=bool(supplier) and r['type']=='purchase',fields={k:supplier.get(k) for k in ['name','country','registration_key']} if supplier and r['type']=='purchase' else {},source='cached_extracted_supplier')
 except Exception:r['counterpartyOcr']=dict(documentId=doc,available=False,fields={},source='unavailable')
 return r
with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:s['records']=list(pool.map(fetch,s['records']))
p.write_text('window.HBK_SNAPSHOT = '+json.dumps(s,ensure_ascii=False)+';\n')
print('Supplier proposals:',sum(r.get('counterpartyOcr',{}).get('available',False) for r in s['records']))
