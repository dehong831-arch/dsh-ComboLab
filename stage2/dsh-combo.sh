#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "$0")"
if [[ ! -f ../stage1/runtime/deps/node_modules/playwright/package.json || ! -f ../stage1/runtime/browsers/chromium-1234/INSTALLATION_COMPLETE || ! -f ../stage1/runtime/browsers/chromium-1234/chrome-win64/chrome.exe ]]; then
  bash ../stage1/preflight.sh
fi
exec node ./cli.mjs "$@"
