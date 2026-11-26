'use strict';

// The viewer's own Web handlers read local evidence and need no outbound fetch.
globalThis.fetch = async () => { throw new Error('Outbound fetch is disabled for the isolated ComboLab viewer'); };
