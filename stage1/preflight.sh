#!/usr/bin/env bash
set -eu
cd -- "$(dirname -- "$0")"
base=$(pwd -W)
mkdir -p -- runtime/tmp runtime/deps runtime/home runtime/appdata runtime/localappdata evidence
export TMPDIR="$base/runtime/tmp" TMP="$base/runtime/tmp" TEMP="$base/runtime/tmp"
export HOME="$base/runtime/home" USERPROFILE="$base/runtime/home"
export APPDATA="$base/runtime/appdata" LOCALAPPDATA="$base/runtime/localappdata"
export PLAYWRIGHT_BROWSERS_PATH="$base/runtime/browsers"
export PLAYWRIGHT_DOWNLOAD_CONNECTION_TIMEOUT=20000
unset INIT_CWD PLAYWRIGHT_CHROMIUM_DOWNLOAD_HOST PLAYWRIGHT_DOWNLOAD_HOST PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS NODE_OPTIONS NODE_TLS_REJECT_UNAUTHORIZED

run() {
  local log=$1 code=0
  shift
  printf '$'
  printf ' %q' "$@"
  printf '\n'
  "$@" >"evidence/$log" 2>&1 || code=$?
  sed -n '1,24p' "evidence/$log"
  printf 'exit=%d (evidence/%s)\n' "$code" "$log"
  return "$code"
}

run preflight-npm.log npm --prefix "$base/runtime/deps" --cache "$base/runtime/npm-cache" --userconfig "$base/runtime/npmrc-user" --globalconfig "$base/runtime/npmrc-global" --registry https://registry.npmjs.org/ --fetch-retries 0 --fetch-timeout 25000 --no-audit --no-fund --ignore-scripts --no-save install playwright@1.62.1
run preflight-playwright.log node ./runtime/deps/node_modules/playwright/cli.js --version
run preflight-chromium.log node ./runtime/deps/node_modules/playwright/cli.js install chromium --no-shell
run preflight-executable.log node -e 'const fs=require("node:fs"); const p=require("./runtime/deps/node_modules/playwright").chromium.executablePath(); console.log(p); if (!fs.statSync(p).isFile()) process.exitCode=1;'
