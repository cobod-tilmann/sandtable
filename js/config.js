// Game balance and static definitions. Tweak numbers here.

export const TILE = 32;            // world pixels per tile
export const MAP_W = 64;
export const MAP_H = 64;
export const POP_MAX = 50;
export const CARRY = 10;           // resources a villager carries per trip

export const RES_TYPES = ['food', 'wood', 'gold', 'stone'];

// Tile resources (stored in map.res as these codes)
export const R = { NONE: 0, TREE: 1, GOLD: 2, STONE: 3, BERRY: 4 };
export const TILE_RES = {
  [R.TREE]:  { res: 'wood',  amount: 100, rate: 0.55 },
  [R.GOLD]:  { res: 'gold',  amount: 300, rate: 0.45 },
  [R.STONE]: { res: 'stone', amount: 250, rate: 0.40 },
  [R.BERRY]: { res: 'food',  amount: 125, rate: 0.60 },
};
export const FARM_RATE = 0.45;

export const START_RES = { food: 200, wood: 200, gold: 100, stone: 100 };

// speed in tiles/second, range in tiles, cooldown in seconds, time = train seconds
export const UNITS = {
  villager:  { name: 'Villager',  hp: 25, speed: 1.6, attack: 3, range: 0.5, cooldown: 1.5, armor: 0, sight: 5, cost: { food: 50 }, time: 12, radius: 0.28 },
  swordsman: { name: 'Swordsman', hp: 60, speed: 1.5, attack: 8, range: 0.5, cooldown: 1.3, armor: 1, sight: 5, cost: { food: 60, gold: 20 }, time: 18, radius: 0.32, military: true },
  archer:    { name: 'Archer',    hp: 35, speed: 1.6, attack: 5, range: 4.5, cooldown: 1.8, armor: 0, sight: 7, cost: { wood: 25, gold: 45 }, time: 20, radius: 0.3, military: true, projectile: true },
};

const ALL = ['food', 'wood', 'gold', 'stone'];

// size = footprint in tiles (square). walkable = units can walk on it (farms).
export const BUILDINGS = {
  towncenter: { name: 'Town Center', short: 'Town Ctr', size: 3, hp: 1200, sight: 8, cost: { wood: 275, stone: 100 }, buildTime: 60, pop: 5, dropoff: ALL, trains: ['villager'], attack: 5, range: 6, cooldown: 2, armor: 3 },
  house:      { name: 'House',       size: 2, hp: 300,  sight: 3, cost: { wood: 30 }, buildTime: 15, pop: 5, armor: 2 },
  farm:       { name: 'Farm',        size: 2, hp: 100,  sight: 2, cost: { wood: 60 }, buildTime: 10, walkable: true, food: 300, armor: 0, resowCost: { wood: 60 }, sowTime: 5 },
  storehouse: { name: 'Storehouse', short: 'Store',  size: 2, hp: 400,  sight: 4, cost: { wood: 100 }, buildTime: 20, dropoff: ALL, armor: 2 },
  barracks:   { name: 'Barracks',    size: 3, hp: 800,  sight: 5, cost: { wood: 150 }, buildTime: 30, trains: ['swordsman', 'archer'], armor: 2 },
  tower:      { name: 'Watch Tower', short: 'Tower', size: 1, hp: 500,  sight: 8, cost: { wood: 25, stone: 100 }, buildTime: 30, attack: 6, range: 7, cooldown: 2, armor: 3 },
};

// Order of the build menu for villagers
export const BUILD_MENU = ['house', 'farm', 'storehouse', 'barracks', 'tower', 'towncenter'];

export const HELP_RADIUS = 8;      // tiles: idle villagers this close to a new foundation come and help
export const INTERACT = 0.6;       // tiles: how close a villager must be to gather/build/drop off

export const PLAYER_COLORS = ['#2f6fdf', '#d6402f'];
export const PLAYER_NAMES = ['You', 'Enemy'];

export const RES_ICON = { food: '🍖', wood: '🪵', gold: '🪙', stone: '🪨' };
