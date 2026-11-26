#!/usr/bin/env bash
set -euo pipefail
set -o noclobber
usage='Usage: bash stage5/pack.sh [output-directory]'
(( $# <= 1 )) || { echo "$usage" >&2; exit 2; }
outdir=$(realpath -e -- "${1:-$(dirname -- "$0")}")
[[ -d "$outdir" ]] || { echo "$usage" >&2; exit 2; }
cd -- "$(dirname -- "$0")"
archive="$outdir/dsh-combolab-0.2.2.tgz"
tar --sort=name --format=ustar --mtime=@0 --owner=0 --group=0 --numeric-owner --mode=0644 \
  --transform='s,^,package/,' -C plugin -cf - cases.js client.js cordis.patch.yml index.js package.json report-store.js routes.js run-manager.js | gzip -n > "$archive"
sha256sum "$archive"
