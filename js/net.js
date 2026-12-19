// Multiplayer client: connection to the relay (server/relay.js) and the lockstep turn runner.
// Works in the browser and in Node 22+ (global WebSocket), so it can be tested headless (tools/netplay.js).
//
// Lockstep: the relay sends numbered turns every 100 ms, each with the commands of both players. Turn n starts
// at simulation tick n × turnTicks: its commands are applied, then turnTicks ticks are run. A turn is only run
// once it has arrived, so both games run the same commands at the same tick. If turns pile up (the tab was
// in the background, a slow phone), the runner catches up faster than real time.
import { apply } from './commands.js';
import { update, serialize, deserialize, setViewer } from './sim.js';
import { SIM_TICK } from './config.js';
import { fnv } from './det.js';

export const RELAY_KEY = 'sandtable.relay';

// ---- lockstep runner (no networking here) ----
export function createRunner({ state, p, turn = 0, turnTicks = 6, hashEvery = 50, sendHash = () => {}, sendSnapshot = () => {} }) {
  const turns = new Map();
  let next = turn, inTurn = 0, acc = 0, lastSeen = turn - 1, snapshotAt = null;
  const r = {
    state, p, turnTicks,
    get next() { return next; },
    get buffered() { return lastSeen - next + 1; },          // turns received but not run yet
    waitingSince: null,                                      // performance time when we ran out of turns
    receive(t) { turns.set(t.n, t.cmds || []); if (t.n > lastSeen) lastSeen = t.n; },
    requestSnapshot(n) { snapshotAt = n; if (n < next) sendSnapshot(n, serialize(state)); },
    // run as many ticks as `seconds` of real time allow (plus catch-up); returns the number of ticks run
    advance(seconds, maxTicks = 24) {
      acc += seconds;
      // catch up: more than 3 turns waiting → run one extra turn's worth now
      if (r.buffered > 3) acc += turnTicks * SIM_TICK;
      let n = 0;
      while (acc >= SIM_TICK - 1e-9 && n < maxTicks) {
        if (inTurn === 0) {
          const cmds = turns.get(next);
          if (!cmds) { acc = Math.min(acc, SIM_TICK); if (r.waitingSince == null) r.waitingSince = nowMs(); break; }
          r.waitingSince = null;
          turns.delete(next);
          for (const c of cmds) apply(state, c);
        }
        update(state, SIM_TICK);
        acc -= SIM_TICK; n++;
        if (++inTurn === turnTicks) {
          inTurn = 0;
          const done = next++;
          if (done % hashEvery === 0) sendHash(done, fnv(serialize(state)));
          if (snapshotAt === done) { snapshotAt = null; sendSnapshot(done, serialize(state)); }
        }
      }
      if (n >= maxTicks) acc = Math.min(acc, turnTicks * SIM_TICK);
      return n;
    },
  };
  return r;
}
const nowMs = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

// ---- connection ----
// handlers: onHosted({code}), onStart({p, state, runner}), onPaused(msg), onResumed(), onDesync(msg), onError(msg), onLeft(msg), onPing(ms), onClose()
export function connect(url, handlers = {}) {
  const h = { onHosted() {}, onStart() {}, onPaused() {}, onResumed() {}, onDesync() {}, onError() {}, onLeft() {}, onPing() {}, onClose() {}, ...handlers };
  const net = { ws: null, runner: null, code: null, p: null, token: null, rtt: null, open: false, closedByUs: false, version: null, hashes: [] };
  let pingT = null, retry = 0, pendingOpen = [];
  const send = msg => { if (net.ws && net.ws.readyState === 1) net.ws.send(JSON.stringify(msg)); else pendingOpen.push(msg); };

  function onMessage(msg) {
    switch (msg.t) {
      case 'hosted': net.code = msg.code; net.p = msg.p; net.token = msg.token; h.onHosted(msg); break;
      case 'start': {
        net.p = msg.p; net.token = msg.token;
        const state = deserialize(msg.state);
        setViewer(state, msg.p);
        net.runner = createRunner({ state, p: msg.p, turn: msg.turn, turnTicks: msg.turnTicks, hashEvery: msg.hashEvery || 50,
          sendHash: (turn, hash) => { net.hashes.push([turn, hash]); if (net.hashes.length > 50) net.hashes.shift(); send({ t: 'hash', turn, h: hash }); },
          sendSnapshot: (turn, s) => send({ t: 'snapshot', turn, state: s }) });
        for (const t of msg.turns || []) net.runner.receive(t);
        h.onStart({ p: msg.p, state, runner: net.runner, code: net.code });
        break;
      }
      case 'turn': if (net.runner) net.runner.receive(msg); break;
      case 'snapshotReq': if (net.runner) net.runner.requestSnapshot(msg.turn); break;
      case 'paused': h.onPaused(msg); break;
      case 'resumed': h.onResumed(msg); break;
      case 'desync': h.onDesync(msg); break;
      case 'error': h.onError(msg); break;
      case 'left': h.onLeft(msg); break;
      case 'pong': net.rtt = nowMs() - msg.id; h.onPing(net.rtt); break;
    }
  }
  function open() {
    const ws = new WebSocket(url);
    net.ws = ws;
    ws.onopen = () => {
      net.open = true; retry = 0;
      if (net.code && net.token != null && net.p != null && net.runner) send({ t: 'rejoin', code: net.code, p: net.p, token: net.token });
      for (const m of pendingOpen.splice(0)) send(m);
      clearInterval(pingT); pingT = setInterval(() => send({ t: 'ping', id: nowMs() }), 2000);
    };
    ws.onmessage = e => { let m; try { m = JSON.parse(typeof e.data === 'string' ? e.data : String(e.data)); } catch (err) { return; } onMessage(m); };
    ws.onclose = () => {
      net.open = false; clearInterval(pingT);
      if (net.closedByUs) return h.onClose();
      // dropped: try to come back (rejoin) if we were in a game, with growing pauses
      if (net.runner && retry < 20) { setTimeout(open, Math.min(8000, 500 * 2 ** retry++)); h.onPaused({ reason: 'reconnecting' }); }
      else h.onClose();
    };
    ws.onerror = () => {};
  }
  open();
  net.host = (state, version) => { net.version = version; send({ t: 'host', version, state: serialize(state) }); };
  net.join = (code, version) => { net.version = version; net.code = String(code).toUpperCase().trim(); send({ t: 'join', code: net.code, version }); };
  net.cmd = cmd => send({ t: 'cmd', cmd });
  net.leave = () => { net.closedByUs = true; send({ t: 'leave' }); setTimeout(() => { try { net.ws.close(); } catch (e) { /* ignore */ } }, 100); clearInterval(pingT); };
  net.drop = () => { try { net.ws.close(); } catch (e) { /* ignore */ } };   // test helper: simulate a lost connection
  return net;
}
