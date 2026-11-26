'use strict';

const [playwrightEntry, executablePath, timeout] = process.argv.slice(2);
const { chromium } = require(playwrightEntry);

let server;
let stopping = false;
let close;

function stop() {
  stopping = true;
  if (server && !close) {
    close = server.close().catch((error) => {
      console.error(error.message);
      process.exitCode = 1;
    }).finally(() => {
      if (process.connected) process.disconnect();
    });
  }
}

process.on('message', (message) => {
  if (message?.type === 'stop') stop();
});
process.on('disconnect', stop);

async function main() {
  server = await chromium.launchServer({
    executablePath, timeout: Number(timeout), headless: true, host: '127.0.0.1',
    handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false,
    args: ['--no-proxy-server', '--disable-background-networking'],
  });
  server.once('close', (code, signal) => {
    if (!stopping) {
      console.error(`Chromium exited before shutdown (code ${code}, signal ${signal})`);
      process.exitCode = 1;
      if (process.connected) process.disconnect();
    }
  });
  if (process.connected) {
    process.send({ type: 'ready', pid: server.process().pid, endpoint: server.wsEndpoint() }, (error) => {
      if (error) stop();
    });
  }
  if (stopping || !process.connected) stop();
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
  if (process.connected) process.disconnect();
});
