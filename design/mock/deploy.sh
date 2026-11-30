#!/usr/bin/env bash
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SITE=/opt/stacks/bk-design/site
BACKUPS=/opt/stacks/bk-design/backups
node --check "$HERE/app.js"
node --check "$HERE/directions.js"
node --check "$HERE/live.js"
node --check "$HERE/register.js"
node --check "$HERE/documents.js"
node --check "$HERE/counterparties.js"
node --check "$HERE/vouchers.js"
node --check "$HERE/draft-vouchers.js"
node --check "$HERE/accounts.js"
node --check "$HERE/vat-directory.js"
node --check "$HERE/vat-project.js"
node --check "$HERE/document-preview.js"
node --check "$HERE/snapshot.js"
mkdir -p "$SITE" "$BACKUPS"
if [[ -f "$SITE/index.html" ]]; then
  backup_dir="$(mktemp -d "$BACKUPS/release-XXXXXXXX")"
  for f in index.html style.css directions.css directions.js live.js register.js documents.js counterparties.js accounts.js vat-directory.js vat-project.js vouchers.js draft-vouchers.js document-preview.js snapshot.js app.js; do
    [[ ! -f "$SITE/$f" ]] || cp "$SITE/$f" "$backup_dir/$f"
  done
fi
# Only publish explicitly exported document files referenced by the approved snapshot.
python3 - "$HERE" "$SITE" <<'PYDOC'
import json,pathlib,shutil,sys
source,site=map(pathlib.Path,sys.argv[1:])
s=json.loads((source/'snapshot.js').read_text().removeprefix('window.HBK_SNAPSHOT = ').rstrip(';\n'))
for record in s['records']:
 for key in ['preview','original']:
  name=record.get(key)
  if not name:continue
  rel=pathlib.PurePosixPath(name)
  if len(rel.parts)!=2 or rel.parts[0]!='documents' or rel.suffix not in ['.png','.jpg','.webp','.pdf','.heic']:raise ValueError('Invalid document path')
  target=site/name;target.parent.mkdir(exist_ok=True)
  temp=target.with_suffix(target.suffix+'.tmp');shutil.copyfile(source/name,temp);temp.chmod(0o644);temp.replace(target)
PYDOC
for f in style.css directions.css directions.js live.js register.js documents.js counterparties.js accounts.js vat-directory.js vat-project.js vouchers.js draft-vouchers.js document-preview.js snapshot.js app.js index.html; do
  install -m 0644 "$HERE/$f" "$SITE/$f.tmp"
  mv "$SITE/$f.tmp" "$SITE/$f"
done
echo "Published mock assets to $SITE"
