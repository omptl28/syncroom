#!/usr/bin/env node
/** CLI entry point: `node server/dist/index.js` (production) or `tsx watch src/index.ts` (dev). */
import { startServer } from './server.js';

const server = await startServer();

// Hosting platforms stop containers with SIGTERM. Close sockets cleanly so clients
// see a normal close and reconnect to the new instance.
let shuttingDown = false;
for (const sig of ['SIGTERM', 'SIGINT'] as const) {
  process.on(sig, () => {
    if (shuttingDown) return;
    shuttingDown = true;
    void server.close().then(() => process.exit(0));
    setTimeout(() => process.exit(1), 5000).unref();
  });
}
