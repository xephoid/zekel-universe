// Keeps a test engine on this machine. The engine listens on every network
// interface and has no setting for the address; load this file before it and
// every port the process opens is at 127.0.0.1 only:
//
//   node --import ./e2e/loopback-only.mjs <the engine's start file>
//
// (A full path must be a file URL: --import file:///C:/...)
// The engine's own "listening on http://0.0.0.0" line is fixed text and still
// says 0.0.0.0. The line this file prints is the real address.

import net from 'node:net';

const HOST = '127.0.0.1';
const listen = net.Server.prototype.listen;

net.Server.prototype.listen = function listenHere(first, ...rest) {
  const callback = rest.findLast((a) => typeof a === 'function');
  let options;
  if (typeof first === 'number' || /^\d+$/.test(first)) options = { port: Number(first), host: HOST };
  else if (typeof first === 'object' && first !== null && 'port' in first) options = { ...first, host: HOST };
  // Anything else is refused rather than opened to the network by mistake.
  else throw new Error('loopback-only: only listen(port) and listen({ port }) are supported');

  this.once('listening', () => {
    const { address, port } = this.address();
    process.stderr.write(`loopback-only: listening on ${address}:${port}\n`);
  });
  return listen.call(this, options, callback);
};
