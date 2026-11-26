import assert from 'node:assert/strict';
import { isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';

const [dshBin, pnpmExe, command] = process.argv.slice(2);
assert(isAbsolute(dshBin) && isAbsolute(pnpmExe) && command === 'plugin');
process.argv.splice(2, 2);
const { runCli } = await import(pathToFileURL(dshBin).href);
await runCli({ packageManager: { command: pnpmExe } });
