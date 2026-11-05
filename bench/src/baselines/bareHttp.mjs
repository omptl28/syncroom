// BASELINE for cold start: the smallest possible Node HTTP server.
// Whatever SyncRoom's startup costs beyond this is our own code + dependencies (Express, Yjs, ws).
import http from 'node:http';
const server = http.createServer((_req, res) => res.end('ok'));
server.listen(Number(process.env.PORT ?? 0), process.env.HOST ?? '127.0.0.1', () => {
  console.log(JSON.stringify({ msg: 'bare http listening', port: server.address().port }));
});
process.on('SIGTERM', () => process.exit(0));
