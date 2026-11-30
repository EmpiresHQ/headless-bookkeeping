#!/usr/bin/env bash
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SITE=/opt/stacks/bk-design/site
BACKUPS=/opt/stacks/bk-design/backups
node --check "$HERE/app.js"
node --check "$HERE/directions.js"
node --check "$HERE/live.js"
node --check "$HERE/register.js"
node --check "$HERE/snapshot.js"
mkdir -p "$SITE" "$BACKUPS"
if [[ -f "$SITE/index.html" ]]; then
  backup_dir="$(mktemp -d "$BACKUPS/release-XXXXXXXX")"
  for f in index.html style.css directions.css directions.js live.js register.js snapshot.js app.js; do
    [[ ! -f "$SITE/$f" ]] || cp "$SITE/$f" "$backup_dir/$f"
  done
fi
for f in style.css directions.css directions.js live.js register.js snapshot.js app.js index.html; do
  install -m 0644 "$HERE/$f" "$SITE/$f.tmp"
  mv "$SITE/$f.tmp" "$SITE/$f"
done
echo "Published mock assets to $SITE"
