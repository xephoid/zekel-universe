// Keeps a local test engine off the network. The engine's HTTP mode listens
// on every interface and has no setting for the address, so load this first:
//
//   node --require <this file> examples/serve.mjs
//
// A server that names no address then listens on 127.0.0.1. One that names
// an address keeps it. For local tests only.

const net = require('node:net');

const listen = net.Server.prototype.listen;

net.Server.prototype.listen = function (first, ...rest) {
  if (first === undefined || first === null || typeof first === 'function') {
    // listen([callback]): any free port.
    if (typeof first === 'function') rest = [first];
    first = 0;
  }
  if (typeof first === 'object') {
    if (first.port !== undefined && !first.host) first = { ...first, host: '127.0.0.1' };
  } else if (Number.isInteger(Number(first)) && typeof rest[0] !== 'string') {
    // listen(port, [backlog], [callback]): the address goes second.
    rest.unshift('127.0.0.1');
  }
  return listen.call(this, first, ...rest);
};
