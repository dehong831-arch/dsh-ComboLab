'use strict';

const [entry, executablePath, mode] = process.argv.slice(2);
const { chromium } = require(entry);
let server;
let stopping = false;
let close;

function stop() {
  stopping = true;
  if (!server || close) return;
  close = server.close().catch(() => { process.exitCode = 1; }).finally(() => {
    if (process.connected) process.disconnect();
  });
}
process.on('message', (message) => { if (message?.type === 'stop') stop(); });
process.on('disconnect', stop);

(async () => {
  server = await chromium.launchServer({
    executablePath, headless: mode !== '--open', timeout: 20_000, host: '127.0.0.1',
    handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false,
    args: ['--no-proxy-server', '--disable-background-networking'],
  });
  server.once('close', (code) => {
    if (stopping) return;
    process.exitCode = code === 0 && mode === '--open' ? 0 : 1;
    if (process.connected) process.disconnect();
  });
  if (!stopping && process.connected) {
    process.send({ type: 'ready', pid: server.process().pid, endpoint: server.wsEndpoint() }, (error) => { if (error) stop(); });
  } else stop();
})().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
  if (process.connected) process.disconnect();
});
