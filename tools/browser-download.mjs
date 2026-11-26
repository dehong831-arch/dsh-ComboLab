import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createWriteStream, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export const chromiumSource = 'https://cdn.playwright.dev/builds/cft/151.0.7922.34/win64/chrome-win64.zip';

export async function downloadChromium(file) {
  const controller = AbortSignal.timeout(180_000);
  let source = new URL(chromiumSource);
  const allowedHosts = ['cdn.playwright.dev', 'storage.googleapis.com', 'playwright.download.prss.microsoft.com', 'playwright.azureedge.net'];
  const urls = [];
  let response;
  for (let i = 0; i < 6; i++) {
    assert(source.protocol === 'https:' && allowedHosts.includes(source.hostname) && !source.username && !source.password);
    urls.push(`${source.origin}${source.pathname}`);
    response = await fetch(source, { redirect: 'manual', signal: controller });
    if (response.status === 200) break;
    const location = response.headers.get('location');
    assert(response.status >= 300 && response.status < 400 && location, `Chromium download HTTP ${response.status}`);
    await response.body?.cancel();
    source = new URL(location, source);
  }
  assert.equal(response.status, 200);
  const hash = createHash('sha256');
  let bytes = 0;
  const record = new Transform({ transform(chunk, _encoding, done) {
    bytes += chunk.length;
    if (bytes > 240_000_000) return done(new Error('Chromium download exceeds its byte limit'));
    hash.update(chunk);
    done(null, chunk);
  } });
  await pipeline(Readable.fromWeb(response.body), record, createWriteStream(file, { flags: 'wx' }), { signal: controller });
  assert.equal(bytes, 201_068_834, 'unexpected Chromium archive size');
  return { urls, bytes, sha256: hash.digest('hex') };
}

if (import.meta.main) {
  const path = resolve(process.argv[2]);
  assert(statSync(dirname(path)).isDirectory() && !existsSync(path));
  const result = await downloadChromium(path);
  writeFileSync(join(dirname(path), 'download.json'), `${JSON.stringify(result, null, 2)}\n`, { flag: 'wx' });
  assert.equal(statSync(path).size, result.bytes);
  console.log(JSON.stringify(result));
}
