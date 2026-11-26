'use strict';

// Windows cannot deliver a cooperative SIGTERM using ChildProcess.kill().
// Forward the private parent IPC message to the CLI's own shutdown handler.
function shutdown() {
  if (!process.emit('SIGTERM')) process.exit(0);
}

process.on('message', (message) => {
  if (message?.type === 'stop') shutdown();
});
process.on('disconnect', shutdown);
// A failed CLI startup must be able to exit without waiting for the parent.
process.channel?.unref();
