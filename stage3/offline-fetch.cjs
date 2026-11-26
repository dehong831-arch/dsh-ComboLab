'use strict';

const fetchFromHost = globalThis.fetch;

globalThis.fetch = async (input, options) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.port !== '3080') {
    return fetchFromHost(input, { ...options, redirect: 'error' });
  }
  console.info(`[combo-offline] blocked host fetch to ${url.origin}`);
  throw new Error('network fetch disabled in offline Web pilot');
};
