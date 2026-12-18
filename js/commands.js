// Player commands as plain objects: { t: 'move', p: 0, ids: [..], x, y, ... }.
// Every change a player makes to the game goes through apply(), so a command can be sent over the network
// and run on every device at the same simulation tick (lockstep multiplayer). In single player the UI applies
// commands at once and uses the return value for its messages; in multiplayer the result is not known when the
// tap happens, so the UI checks beforehand (placeProblem, canAfford, ...) and the sim checks again here.
// Commands are checked against the player who sent them: units, buildings and walls must be theirs.
import { BUILDINGS } from './config.js';
import * as S from './sim.js';
import { toggleRoute, setDig } from './economy.js';
import { cmdTradeOrder } from './sites.js';
import { setGateMode, cmdPost, buildWall, cmdMakeGate, cmdUpgradeWall, cmdCancelUpgrade } from './walls.js';
import { buildRoad, cancelRoadJob, removeRoad } from './roads.js';

const live = (s, id) => { const e = s.byId.get(id); return e && !e.dead ? e : null; };
const own = (s, p, id) => { const e = live(s, id); return e && e.owner === p ? e : null; };
// only the sender's own units, as plain ids
const ids = (s, p, list) => (Array.isArray(list) ? list : []).filter(id => own(s, p, id) && own(s, p, id).kind === 'u');
const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : NaN);
const int = v => (Number.isInteger(v) ? v : NaN);
// a building of the sender's (or null): handlers return undefined when the command is not allowed
const ownB = (s, p, id) => { const b = own(s, p, id); return b && b.kind === 'b' ? b : null; };

export const COMMANDS = {
  // --- units ---
  move:   (s, p, c) => Number.isFinite(c.x) && Number.isFinite(c.y) ? S.cmdMove(s, ids(s, p, c.ids), c.x, c.y, !!c.amove) : undefined,
  attack: (s, p, c) => live(s, c.target) && live(s, c.target).owner !== p ? S.cmdAttack(s, ids(s, p, c.ids), c.target) : undefined,
  gather: (s, p, c) => S.cmdGather(s, ids(s, p, c.ids), int(c.tx), int(c.ty)),
  stop:   (s, p, c) => S.cmdStop(s, ids(s, p, c.ids)),
  build:  (s, p, c) => ownB(s, p, c.bid) && S.cmdBuild(s, ids(s, p, c.ids), c.bid),
  repair: (s, p, c) => ownB(s, p, c.bid) && S.cmdRepair(s, ids(s, p, c.ids), c.bid),
  work:   (s, p, c) => ownB(s, p, c.bid) && S.cmdWork(s, ids(s, p, c.ids), c.bid),
  farm:   (s, p, c) => ownB(s, p, c.bid) && S.cmdFarm(s, ids(s, p, c.ids), c.bid),
  dropoff:(s, p, c) => ownB(s, p, c.bid) && S.cmdDropoff(s, ids(s, p, c.ids), c.bid),
  loot:   (s, p, c) => ownB(s, p, c.bid) && S.cmdLoot(s, ids(s, p, c.ids), c.bid),
  helpDemolish: (s, p, c) => ownB(s, p, c.bid) && S.cmdHelpDemolish(s, ids(s, p, c.ids), c.bid),
  pave:   (s, p, c) => S.cmdPave(s, ids(s, p, c.ids), p),
  patrol: (s, p, c) => ownB(s, p, c.a) && ownB(s, p, c.b) ? S.cmdPatrol(s, ids(s, p, c.ids), c.a, c.b) : 'Tap two of your towers',
  post:   (s, p, c) => ownB(s, p, c.gate) && cmdPost(s, ids(s, p, c.ids), c.gate),
  // --- buildings ---
  place:  (s, p, c) => BUILDINGS[c.type] && !BUILDINGS[c.type].special ? S.cmdPlaceBuilding(s, p, c.type, int(c.tx), int(c.ty), ids(s, p, c.ids), { queue: !!c.queue }) : { ok: false },
  train:  (s, p, c) => ownB(s, p, c.bid) ? S.cmdTrain(s, c.bid, c.unit) : { ok: false },
  cancelTrain: (s, p, c) => ownB(s, p, c.bid) && S.cmdCancelTrain(s, c.bid, int(c.i)),
  rally:  (s, p, c) => { const b = ownB(s, p, c.bid); if (b) b.rally = c.rally && Number.isFinite(c.rally.x) ? { ...c.rally } : null; },
  demolish: (s, p, c) => S.cmdDemolish(s, p, c.bid),
  stopDemolish: (s, p, c) => ownB(s, p, c.bid) && S.cmdStopDemolish(s, c.bid),
  crop:   (s, p, c) => ownB(s, p, c.bid) && (c.crop === 'food' || c.crop === 'wheat') && S.cmdSetCrop(s, c.bid, c.crop),
  resow:  (s, p, c) => ownB(s, p, c.bid) && S.cmdSetResow(s, c.bid, !!c.on),
  dig:    (s, p, c) => { const b = ownB(s, p, c.bid); return b ? setDig(s, b, int(c.code)) : false; },
  route:  (s, p, c) => ownB(s, p, c.from) && ownB(s, p, c.to) ? toggleRoute(s, c.from, c.to) : null,
  trade:  (s, p, c) => ownB(s, p, c.bid) && cmdTradeOrder(s, c.bid, c.good, int(c.n)),
  // --- walls and roads ---
  gateMode: (s, p, c) => ownB(s, p, c.bid) && (c.mode === 'open' || c.mode === 'close') && setGateMode(s, c.bid, c.mode),
  wall:   (s, p, c) => (c.kind === 'wood' || c.kind === 'stone') && Array.isArray(c.fresh) ? buildWall(s, p, { kind: c.kind, fresh: c.fresh.map(f => ({ x: int(f.x), y: int(f.y), gate: !!f.gate })) }) : 0,
  makeGate: (s, p, c) => cmdMakeGate(s, p, c.wall),
  upgradeWall: (s, p, c) => cmdUpgradeWall(s, p, c.wall, c.max == null ? Infinity : num(c.max)),
  cancelUpgrade: (s, p, c) => cmdCancelUpgrade(s, p, c.wall),
  road:   (s, p, c) => Array.isArray(c.tiles) ? buildRoad(s, p, c.tiles.map(([x, y]) => [int(x), int(y)])) : 0,
  roadCancel: (s, p, c) => cancelRoadJob(s, p, int(c.x), int(c.y)),
  roadRemove: (s, p, c) => removeRoad(s, p, int(c.x), int(c.y)),
};

// Run one command for player cmd.p. Returns what the underlying sim function returns (undefined if refused).
export function apply(state, cmd) {
  const f = cmd && COMMANDS[cmd.t];
  if (!f || !(cmd.p === 0 || cmd.p === 1)) return undefined;
  return f(state, cmd.p, cmd);
}
