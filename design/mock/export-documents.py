#!/usr/bin/env python3
"""Explicitly approved public document export. No credentials enter the web root."""
import concurrent.futures, json, os, pathlib, subprocess, urllib.request
root=pathlib.Path(__file__).parent
p=root/'snapshot.js'
snapshot=json.loads(p.read_text().removeprefix('window.HBK_SNAPSHOT = ').rstrip(';\n'))
config=json.loads((pathlib.Path.home()/'.config/hbk/config.json').read_text())
profile=config['profiles'][os.environ.get('HBK_PROFILE',config['currentProfile'])]
base=os.environ.get('HBK_URL',profile['baseUrl']).rstrip('/')
token=os.environ.get('HBK_TOKEN',profile['token'])
def read(*args):return json.loads(subprocess.check_output(['hbk',*args]))
records={**{'p'+str(x['id']):x for x in read('expenses','get-expenses')['expenses']},**{'s'+str(x['id']):x for x in read('sales-invoices','get-invoices')['invoices']}}
assets=root/'documents';assets.mkdir(exist_ok=True,mode=0o700)
def fetch(path):
 request=urllib.request.Request(base+path,headers={'Authorization':'Bearer '+token,'User-Agent':'hbk-design-snapshot'})
 with urllib.request.urlopen(request,timeout=90) as response:return response.read()
def export(x):
 doc=records.get(x['id'],{}).get('document_id')
 if not doc:return x
 for field in ['preview','original']:x.pop(field,None)
 try:
  data=fetch(f'/api/documents/{doc}/file')
  ext='pdf' if data.startswith(b'%PDF') else 'png' if data.startswith(b'\x89PNG') else 'jpg' if data.startswith(b'\xff\xd8\xff') else 'webp' if data[:4]==b'RIFF' and data[8:12]==b'WEBP' else 'heic' if data[4:8]==b'ftyp' and data[8:12] in [b'heic',b'heix',b'mif1'] else None
  if ext:
   target=assets/(x['id']+'.'+ext);target.write_bytes(data);target.chmod(0o600);x['original']='documents/'+target.name
   x['originalType']=ext
  data=fetch(f'/api/documents/{doc}/preview?size=lg')
  if data.startswith(b'\x89PNG'):
   target=assets/(x['id']+'-preview.png');target.write_bytes(data);target.chmod(0o600);x['preview']='documents/'+target.name
 except Exception as error:print(x['id'],type(error).__name__,flush=True)
 return x
with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:snapshot['records']=list(pool.map(export,snapshot['records']))
p.write_text('window.HBK_SNAPSHOT = '+json.dumps(snapshot,ensure_ascii=False)+';\n')
print('Originals:',sum(bool(x.get('original')) for x in snapshot['records']),'previews:',sum(bool(x.get('preview')) for x in snapshot['records']))
