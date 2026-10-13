'use strict';
// Preloaded into the API process by the golden recorder only (src/record/
// nest.ts), never by the API itself. It makes a recording deterministic:
//
// - Date reads one frozen instant, GOLDEN_NOW_MS, so error timestamps,
//   "now"-relative statuses, token checks and seeders' dates repeat exactly.
//   The recorder moves it per scenario over the IPC channel. Instances are
//   real Dates (shared prototype), and the replacement keeps the name "Date",
//   which Mongoose resolves schema types by.
// - Every listening server binds to loopback, so the synthetic API is never
//   reachable from the network while it records.
const http = require('node:http');

const RealDate = Date;
let frozenMs = Number(process.env.GOLDEN_NOW_MS);
if (!Number.isSafeInteger(frozenMs)) throw new Error('nest-clock: GOLDEN_NOW_MS must be epoch milliseconds');

function GoldenDate(...args) {
  if (!new.target) return new RealDate(frozenMs).toString();
  return args.length === 0 ? new RealDate(frozenMs) : new RealDate(...args);
}
Object.defineProperty(GoldenDate, 'name', { value: 'Date' });
Object.defineProperty(GoldenDate, 'length', { value: 7 });
GoldenDate.prototype = RealDate.prototype;
GoldenDate.now = () => frozenMs;
GoldenDate.parse = RealDate.parse;
GoldenDate.UTC = RealDate.UTC;
globalThis.Date = GoldenDate;

process.on('message', (message) => {
  if (message && Number.isSafeInteger(message.goldenNowMs)) {
    frozenMs = message.goldenNowMs;
    process.send({ goldenNowAck: frozenMs });
  }
});

const listen = http.Server.prototype.listen;
http.Server.prototype.listen = function loopbackListen(...args) {
  const port = args[0];
  if ((typeof port === 'number' || /^\d+$/.test(String(port))) && typeof args[1] !== 'string') {
    args.splice(1, 0, '127.0.0.1');
  }
  return listen.apply(this, args);
};
