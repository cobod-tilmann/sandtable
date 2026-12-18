// Game balance and static definitions. Tweak numbers here.

export const TILE = 32;            // world pixels per tile
export const MAP_W = 64;
export const MAP_H = 64;
export const POP_MAX = 50;
export const CARRY = 10;           // resources a villager carries per trip

export const RES_TYPES = ['food', 'wood', 'gold', 'stone'];

// Tile resources (stored in map.res as these codes)
export const R = { NONE: 0, TREE: 1, GOLD: 2, STONE: 3, BERRY: 4, IRON: 5 };
export const TILE_RES = {
  [R.TREE]:  { res: 'wood',  amount: 100, rate: 0.55 },
  [R.GOLD]:  { res: 'gold',  amount: 300, rate: 0.45 },
  [R.STONE]: { res: 'stone', amount: 250, rate: 0.40 },
  [R.BERRY]: { res: 'food',  amount: 125, rate: 0.60 },
  [R.IRON]:  { res: 'iron',  amount: 250, rate: 0.40 },
};
export const FARM_RATE = 0.45;

// Goods made in production chains (shown in the second row of the top bar)
export const GOODS = ['wheat', 'flour', 'bread', 'iron', 'tools', 'wool', 'cloth', 'sheep', 'meat', 'fish'];
export const START_RES = { food: 200, wood: 200, gold: 100, stone: 100, wheat: 0, flour: 0, bread: 0, iron: 0, tools: 0, wool: 0, cloth: 0, sheep: 0, meat: 0, fish: 0 };

// speed in tiles/second, range in tiles, cooldown in seconds, time = train seconds
export const UNITS = {
  villager:  { name: 'Villager',  hp: 25, speed: 1.6, attack: 3, range: 0.5, cooldown: 1.5, armor: 0, sight: 5, cost: { food: 50 }, time: 12, radius: 0.28 },
  swordsman: { name: 'Swordsman', hp: 60, speed: 1.5, attack: 8, range: 0.5, cooldown: 1.3, armor: 1, sight: 5, cost: { food: 60, gold: 20 }, time: 18, radius: 0.32, military: true },
  watchman:  { name: 'Watchman',  hp: 45, speed: 1.7, attack: 5, range: 0.5, cooldown: 1.4, armor: 1, sight: 8, cost: { food: 40, gold: 10 }, time: 14, radius: 0.3, military: true },
  manatarms: { name: 'Man-at-Arms', hp: 100, speed: 1.4, attack: 12, range: 0.5, cooldown: 1.4, armor: 3, sight: 5, cost: { food: 60, gold: 40, tools: 3 }, time: 24, radius: 0.34, military: true },
  crossbow:  { name: 'Crossbowman', hp: 45, speed: 1.6, attack: 8, range: 5, cooldown: 2.0, armor: 1, sight: 7, cost: { wood: 40, gold: 40, tools: 2 }, time: 24, radius: 0.3, military: true, projectile: true },
  archer:    { name: 'Archer',    hp: 35, speed: 1.6, attack: 5, range: 4.5, cooldown: 1.8, armor: 0, sight: 7, cost: { wood: 25, gold: 45 }, time: 20, radius: 0.3, military: true, projectile: true },
  // fantasy units, trained only at a claimed School of Magic (at most FANTASY_MAX alive per side, both kinds together)
  mage:      { name: 'Mage',      hp: 40, speed: 1.5, attack: 2, range: 4, cooldown: 2.0, armor: 0, sight: 7, cost: { gold: 50, cloth: 20 }, time: 30, radius: 0.3, military: true, projectile: true, fantasy: true,
               heal: { hp: 25, range: 5, cooldown: 6 } },
  wizard:    { name: 'Wizard',    hp: 40, speed: 1.5, attack: 3, range: 4, cooldown: 2.0, armor: 0, sight: 7, cost: { gold: 60, cloth: 20 }, time: 30, radius: 0.3, military: true, projectile: true, fantasy: true,
               fireball: { dmg: 18, radius: 1.5, range: 6, cooldown: 12 } },
};
export const FANTASY_MAX = 3;

const ALL = ['food', 'wood', 'gold', 'stone', 'iron', 'wheat'];

// size = footprint in tiles (square). walkable = units can walk on it (farms).
export const BUILDINGS = {
  towncenter: { name: 'Town Center', short: 'Town Ctr', size: 3, hp: 1200, sight: 8, cost: { wood: 275, stone: 100 }, buildTime: 60, pop: 5, dropoff: ALL, trains: ['villager'], attack: 5, range: 6, cooldown: 2, armor: 3 },
  house:      { name: 'House',       size: 2, hp: 300,  sight: 3, cost: { wood: 30 }, buildTime: 15, pop: 5, armor: 2 },
  farm:       { name: 'Farm',        size: 2, hp: 100,  sight: 2, cost: { wood: 60 }, buildTime: 10, walkable: true, food: 300, armor: 0, resowCost: { wood: 60 }, sowTime: 5 },
  storehouse: { name: 'Storehouse', short: 'Store',  size: 2, hp: 400,  sight: 4, cost: { wood: 100 }, buildTime: 20, dropoff: ALL, armor: 2 },
  barracks:   { name: 'Barracks',    size: 3, hp: 800,  sight: 5, cost: { wood: 150 }, buildTime: 30, trains: ['watchman', 'swordsman', 'archer', 'manatarms', 'crossbow'], armor: 2 },
  // production: one worker (villager); takes inputs from stock, a cart brings the output to the nearest Storehouse/Town Center
  mill:       { name: 'Mill',        size: 2, hp: 400, sight: 3, cost: { wood: 100, stone: 20 }, buildTime: 25, armor: 2, prod: { in: { wheat: 2 }, out: { flour: 1 }, time: 10 } },
  bakery:     { name: 'Bakery',      size: 2, hp: 400, sight: 3, cost: { wood: 80, stone: 30 },  buildTime: 25, armor: 2, prod: { in: { flour: 1 }, out: { bread: 2 }, time: 10 } },
  // sheep farm: wool, and every 3rd batch an old sheep for the butcher (side product)
  sheepfarm:  { name: 'Sheep Farm',  short: 'Sheep', size: 2, hp: 300, sight: 3, cost: { wood: 80 }, buildTime: 20, armor: 1, prod: { in: {}, out: { wool: 1 }, time: 12, side: { good: 'sheep', n: 1, every: 3, batch: 2 } } },
  butcher:    { name: 'Butcher',     size: 2, hp: 400, sight: 3, cost: { wood: 80, stone: 20 }, buildTime: 25, armor: 2, prod: { in: { sheep: 1 }, out: { meat: 4 }, time: 12 } },
  // fishery: its fisher rows out onto water within `radius`; fished spots recover slowly
  fishery:    { name: 'Fishery',     size: 2, hp: 300, sight: 5, cost: { wood: 70 }, buildTime: 20, armor: 1, prod: { in: {}, out: { fish: 1 }, time: 0, batch: 10 }, fish: { radius: 7, rate: 0.5, carry: 10 } },
  weaver:     { name: 'Weaver',      size: 2, hp: 400, sight: 3, cost: { wood: 100, stone: 30 }, buildTime: 25, armor: 2, prod: { in: { wool: 2 }, out: { cloth: 1 }, time: 12 } },
  chapel:     { name: 'Chapel',      size: 2, hp: 600, sight: 4, cost: { wood: 120, stone: 80 }, buildTime: 40, armor: 3, service: 10 },
  // gathering hut: its workers (loggers) fell trees within `radius` and bring the wood to the hut
  lumberjack: { name: 'Lumberjack Hut', short: 'Lumber', size: 2, hp: 300, sight: 5, cost: { wood: 60 }, buildTime: 20, armor: 1, workers: 2,
                prod: { in: {}, out: { wood: 1 }, time: 0, batch: 15 }, gather: { codes: [1], radius: 6, rateMul: 1.5, carry: 15 } },
  // Mine: its miners dig a deposit within the radius (iron, gold or stone; switchable if several are in reach)
  ironmine:   { name: 'Mine', short: 'Mine', size: 2, hp: 400, sight: 4, cost: { wood: 80, stone: 20 }, buildTime: 25, armor: 2, workers: 2,
                prod: { in: {}, out: { iron: 1 }, time: 0, batch: 10 }, gather: { codes: [5, 2, 3], radius: 5, rateMul: 1.6, carry: 10 } },
  toolmaker:  { name: 'Toolmaker',   short: 'Tools', size: 2, hp: 400, sight: 3, cost: { wood: 100, stone: 50 }, buildTime: 30, armor: 2, prod: { in: { iron: 2, wood: 1 }, out: { tools: 1 }, time: 15 } },
  // boundary post: claims land next to your territory, nothing else
  marker:     { name: 'Boundary Post', short: 'Post', size: 1, hp: 150, sight: 4, cost: { wood: 20 }, buildTime: 5, armor: 1, nearTerritory: true },
  tower:      { name: 'Watch Tower', short: 'Tower', size: 1, hp: 500,  sight: 8, cost: { wood: 25, stone: 100 }, buildTime: 30, attack: 6, range: 7, cooldown: 2, armor: 3 },
  // Mason's Yard: its Mason builds and repairs stone walls and gates, and upgrades palisades to stone
  masonyard:  { name: "Mason's Yard", short: 'Mason', size: 2, hp: 400, sight: 3, cost: { wood: 60, stone: 20 }, buildTime: 25, armor: 2, workers: 1, mason: true },
  // walls: drawn as a line like roads; one tile each. masonBuilt = only Masons build and repair them
  palisade:   { name: 'Palisade',    size: 1, hp: 120, sight: 1, cost: { wood: 2 }, buildTime: 3, armor: 2, wall: 'wood' },
  stonewall:  { name: 'Stone Wall',  size: 1, hp: 400, sight: 1, cost: { stone: 3 }, buildTime: 6, armor: 6, wall: 'stone', masonBuilt: true },
  gate:       { name: 'Gate',        size: 1, hp: 300, sight: 2, cost: { wood: 15 }, buildTime: 8, armor: 2, wall: 'wood', gate: true },
  stonegate:  { name: 'Stone Gate',  size: 1, hp: 600, sight: 2, cost: { stone: 10, wood: 5 }, buildTime: 12, armor: 6, wall: 'stone', gate: true, masonBuilt: true },
  // special sites: only placed in the map builder, can't be built, demolished or damaged – only claimed
  tradeport:  { name: 'Trade Port',  short: 'Port', size: 2, hp: 800, sight: 6, cost: {}, buildTime: 30, armor: 3, special: true, workers: 2, trade: true },
  castle:     { name: 'Abandoned Castle', short: 'Castle', size: 3, hp: 2000, sight: 7, cost: {}, buildTime: 60, armor: 5, special: true, loot: true },
  magicschool:{ name: 'School of Magic', short: 'Magic', size: 2, hp: 1000, sight: 6, cost: {}, buildTime: 40, armor: 4, special: true, trains: ['mage', 'wizard'] },
};
export const SPECIAL_SITES = ['tradeport', 'castle', 'magicschool'];
// stone version of each wooden wall part (upgrade by a Mason)
export const WALL_UPGRADE = { palisade: 'stonewall', gate: 'stonegate' };
// Trade port: base price in gold per unit; each unit bought raises that good's price by `rise`
// (relative); it drifts back to base by `recover` every `recoverEvery` s. A trader carries up to `load`.
export const TRADE = { goods: { food: 1, wood: 1, stone: 1.5, wool: 1.5, iron: 3 }, rise: 0.02, recover: 0.01, recoverEvery: 10, load: 15, wait: 3 };
// Abandoned castle: default stock and guards (set per castle in the map builder); its cart hauls cartLoad per trip
export const CASTLE = { stock: { wood: 300, stone: 200, gold: 150, iron: 50 }, guards: 4, cartLoad: 25, stockSizes: { small: 0.5, normal: 1, large: 2 } };
// neutral guards attack anyone within `aggro` tiles of their post and never go further than `leash`
export const GUARD = { aggro: 6, leash: 8 };
// Gates: 1–3 touching tiles form one gate. 'close' mode shuts it (also for own units) while a rival unit is
// within shutRange. Up to `posts` military units per gate: ranged ones stand on the wall (+rangeBonus,
// damage × wallDamage), melee ones hold behind the gate and go out against rivals within `sally` tiles.
export const GATE = { maxWidth: 3, posts: 4, shutRange: 3, rangeBonus: 1, wallDamage: 0.5, sally: 4 };

// Order of the build menu for villagers
export const BUILD_MENU = ['fishery', 'butcher', 'marker', 'house', 'farm', 'storehouse', 'lumberjack', 'mill', 'bakery', 'sheepfarm', 'weaver', 'chapel', 'ironmine', 'toolmaker', 'barracks', 'tower', 'towncenter'];
// Build menu groups (value streams); tapping a group shows its buildings
export const BUILD_GROUPS = [
  { id: 'town',  icon: '🏠', label: 'Town',     items: ['house', 'storehouse', 'marker', 'chapel', 'towncenter'] },
  { id: 'food',  icon: '🌾', label: 'Food',     items: ['farm', 'mill', 'bakery', 'fishery', 'butcher'] },
  { id: 'cloth', icon: '🐑', label: 'Sheep',    items: ['sheepfarm', 'weaver', 'butcher'] },
  { id: 'tools', icon: '⛏️', label: 'Raw & tools', items: ['lumberjack', 'ironmine', 'toolmaker'] },
  { id: 'army',  icon: '⚔️', label: 'Military', items: ['barracks', 'tower', 'masonyard'] },
];

// Roads: units walk at `offroad` × speed on open ground, full speed on roads.
// `prefer`: pathfinding counts an open-ground tile as this many road tiles, so units stay on
// the road unless the detour is more than about `prefer` × the direct way
export const ROAD = { offroad: 0.7, prefer: 2, cost: { stone: 2 }, refund: { stone: 1 }, time: 1.2 }; // time: seconds per tile for one villager
export const DEMOLISH = { timeFactor: 0.5, minTime: 6 }; // one villager takes buildTime × timeFactor

export const HELP_RADIUS = 8;      // tiles: idle villagers this close to a new foundation come and help
export const INTERACT = 0.6;       // tiles: how close a villager must be to gather/build/drop off

// ---------- v0.2 economy (Anno style) ----------

// Territory radius (tiles from the building centre) claimed by each finished building, so the town
// grows as you build. Most buildings must stand inside your territory; FREE_PLACE buildings may go
// anywhere you have explored (big jumps). Buildings not listed claim TERRITORY_DEFAULT.
export const TERRITORY = { towncenter: 10, storehouse: 7, chapel: 5, tower: 4, farm: 2, marker: 5, tradeport: 4, castle: 4, magicschool: 4, palisade: 0, stonewall: 0, gate: 0, stonegate: 0 };
export const TERRITORY_DEFAULT = 3;
export const HOUSE_TERRITORY = [3, 4, 5];
// Watchmen patrolling between two Watch Towers claim a corridor: tower land radius on both sides of
// the line between them. Towers at most maxDist apart; the corridor lapses `lapse` s after the last watchman.
export const PATROL = { maxDist: 20, lapse: 30 };           // hut, citizen house, townhouse
export const TC_GROWTH = { per: 13, max: 8 };       // Town Center radius +1 per 13 residents (up to +8)
export const FREE_PLACE = ['towncenter', 'storehouse', 'tower'];

// Houses: residents live here, consume goods and pay taxes. Tier 0 = new house.
// needs: goods taken from your stock (per resident per minute in CONSUME) or 'chapel' (service in range).
// tax = gold per resident per minute at full satisfaction. up = cost to upgrade INTO this tier.
export const HOUSE_TIERS = [
  { name: 'Peasant hut',   people: 'Peasants', cap: 4,  needs: ['food'],                              tax: 2 },
  { name: 'Citizen house', people: 'Citizens', cap: 8,  needs: ['food', 'bread', 'protein'],                     tax: 3, up: { wood: 25 } },
  { name: 'Townhouse',     people: 'Patricians', cap: 12, needs: ['food', 'bread', 'protein', 'cloth', 'chapel'], tax: 4, up: { wood: 40, tools: 2 } },
];
export const CONSUME = { food: 1, bread: 0.5, protein: 0.4, cloth: 0.3 };   // per resident per minute
// composite needs: satisfied by any of these goods (taken in this order)
export const NEED_GOODS = { protein: ['fish', 'meat'] };
export const GROW_TIME = 15;       // s per new resident while needs are met
export const LEAVE_TIME = 20;      // s per resident leaving while food is short
export const UPGRADE_TIME = 20;    // s a full house must have its next tier's needs before upgrading
export const GOALS = [
  { id: 'conquest', label: '⚔️ Conquest', sub: 'Destroy the enemy Town Center and villagers' },
  { id: 'res100', label: '🏘️ 100 residents', sub: 'Grow your town to 100 residents', residents: 100 },
  { id: 'res200', label: '🏘️ 200 residents', sub: 'A bigger city: 200 residents', residents: 200 },
];

// Enemy difficulty (New game; switchable in the menu). Everything here only changes the computer opponent:
// gather: multiplier on what its villagers and farmers drop off; bonus: extra starting resources;
// think: seconds between AI decisions; vills / army: max villagers / soldiers;
// firstAttack, waveGap: seconds (aggressive mode); wave, waveGrow: soldiers in the first wave / more per wave;
// peaceRatio: friendly mode, army at most this × the player's.
export const DIFFICULTY = {
  easy:   { label: '🙂 Easy',   sub: 'Slower enemy, smaller armies',   gather: 0.75, bonus: {},                                       think: 2,   vills: 18, army: 16, firstAttack: 600, waveGap: 210, wave: 3, waveGrow: 1, peaceRatio: 1.0 },
  normal: { label: '😐 Normal', sub: 'A fair fight',                    gather: 1,    bonus: {},                                       think: 1,   vills: 28, army: 30, firstAttack: 420, waveGap: 150, wave: 4, waveGrow: 2, peaceRatio: 1.25 },
  hard:   { label: '😠 Hard',   sub: 'Faster economy, earlier attacks', gather: 1.3,  bonus: { food: 100, wood: 100, gold: 50, stone: 50 }, think: 0.7, vills: 34, army: 40, firstAttack: 330, waveGap: 120, wave: 5, waveGrow: 3, peaceRatio: 1.5 },
};
export const DIFFICULTY_IDS = ['easy', 'normal', 'hard'];

// Fixed simulation step (s). The game loop always advances the simulation in steps of exactly this size,
// so the result does not depend on the frame rate (needed for lockstep multiplayer: every device must
// step identically). 1/60 matches what a 60 Hz phone did before, so behaviour is unchanged.
export const SIM_TICK = 1 / 60;

export const PLAYER_COLORS = ['#2f6fdf', '#d6402f'];
PLAYER_COLORS[-1] = '#9a8f7a';      // unclaimed buildings (custom maps)
PLAYER_COLORS[-2] = '#5d6168';      // neutral castle guards
export const NEUTRAL = -2;          // owner of neutral guards: they fight everyone
// stand next to an unclaimed building for `time` s, no rival unit within `guard` tiles. Special sites can
// be taken from their owner the same way in `reclaim` s. The AI looks for sites within aiRange / aiSpecial tiles.
export const CLAIM = { time: 5, range: 1.5, guard: 5, reclaim: 10, aiRange: 22, aiSpecial: 30 };
export const PLAYER_NAMES = ['You', 'Enemy'];

export const RES_ICON = { food: '🍖', wood: '🪵', gold: '🪙', stone: '🪨', wheat: '🌾', flour: '🍚', bread: '🍞', iron: '⛓️', tools: '🛠️', wool: '🧶', cloth: '👕', sheep: '🐏', meat: '🥩', fish: '🐟', protein: '🐟' };
export const PROD_BUFFER = 4;      // default cart load (prod.batch overrides); a building stops producing at 2 loads in store
export const CART_SPEED = 2.2;     // tiles/s
export const CART_RANGE = 16;      // max distance (tiles) to a Storehouse/Town Center for carts
export const IN_CAP = 10;          // input store of a production building, per good
export const ROUTE_RANGE = 12;     // max distance (tiles, centre to centre) of a supply route
export const FETCH_MAX = 6;
export const HUT_BUFFER = 45;      // wood a lumberjack hut holds before its loggers wait
// What a villager working at a building is called (and how it is dressed)
export const JOBS = { tradeport: 'Trader', masonyard: 'Mason', farm: 'Farmer', lumberjack: 'Logger', ironmine: 'Miner', mill: 'Miller', bakery: 'Baker', toolmaker: 'Smith', sheepfarm: 'Shepherd', weaver: 'Weaver', butcher: 'Butcher', fishery: 'Fisher' };        // goods a cart fetches from the storehouse per trip
