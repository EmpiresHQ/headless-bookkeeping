#!/usr/bin/env python3
"""Export only confirmed object/payment links; never infer a link from names or amounts."""
import concurrent.futures,json,pathlib,subprocess
p=pathlib.Path(__file__).with_name('snapshot.js');s=json.loads(p.read_text().removeprefix('window.HBK_SNAPSHOT = ').rstrip(';\n'))
def read(*args):return json.loads(subprocess.check_output(['hbk',*args]))
matches={}
for statement in read('bank','list-statements'):
 for m in read('reconciliation','list-matches',str(statement['id'])):
  if m['status']=='active':matches[m['id']]=m
def fetch(mid):
 f=read('reconciliation','get-match-facts',str(mid));t=f['target'];kind=t['kind'];obj=t.get('objectId')
 return dict(id=mid,record=('p' if kind=='expense' else 's')+str(obj) if obj and kind in ['expense','sales_invoice'] else None,transaction='t'+str(f['bankTransaction']['id']),amount=f['amountMatched']/100,currency=f['baseCurrency'],status=f['status'])
with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:s['settlements']=list(pool.map(fetch,matches))
p.write_text('window.HBK_SNAPSHOT = '+json.dumps(s,ensure_ascii=False)+';\n')
print('Confirmed matches',len(s['settlements']),'identified objects',sum(x['record'] is not None for x in s['settlements']))
