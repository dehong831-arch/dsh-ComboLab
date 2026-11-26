#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "$0")"
mkdir -p -- archives
for name in theme panel; do
  tar --sort=name --format=ustar --mtime=@0 --owner=0 --group=0 --numeric-owner --mode=0644 --transform='s,^,package/,' -C "src/$name" -cf - client.js cordis.patch.yml index.js package.json | gzip -n > "archives/$name.tgz"
done
sha256sum archives/theme.tgz archives/panel.tgz
