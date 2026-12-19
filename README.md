# Sandtable

A small real-time strategy game for the browser, built for touch screens and offline play.
It is a Progressive Web App: plain HTML, CSS and JavaScript with no build step and no dependencies.

## Play

Open the GitHub Pages URL in Safari on iPhone, tap **Share → Add to Home Screen**, then launch it from the icon.
After the first launch it runs fully offline.

## Tutorial (v0.5)

Menu → 🎓 **Tutorial** starts a guided first game (fixed map, friendly enemy, a few extra resources).
A card above the bottom panel explains one thing at a time, an arrow or a pulsing button shows what to tap,
and the step moves on by itself once it is done: camera, selecting, gathering wood and food, training,
a house, territory, a farm, residents and taxes, the economy view, a barracks, a swordsman, moving the army.
New players (no save yet) see it as the first button; everyone else finds it under ☰ → ❓ Help.
The tutorial game has its own save slot (`sandtable.tutorial.save`), so it never replaces the real game's autosaves; Help → Resume tutorial picks it up again. Skip ends it.

## Help (v0.5.1)

☰ → ❓ Help: start/resume the tutorial, 🔗 **Production map** and 📖 How to play.
The production map is built from `config.js` (recipes, mine/lumberjack sources, house needs, unit costs), so it stays in step with the game:
producers (incl. villagers gathering by hand) → goods → processing → houses and units; the Chapel sits next to the houses it serves. Special sites (Trade Port, Abandoned Castle) are hidden until ✨ Special sites is switched on. Line ends are spread over each box's side to keep it readable. Tap a node to light up everything upstream and downstream of it, with a short description; − / + zoom. Code: `js/flowmap.js`.
Code: `js/tutorial.js` (steps in `STEPS`).

## Controls

- Tap a unit to select it; double-tap selects all units of that type on screen; ⬚ then drag = box select
- With units selected: tap ground = move, tap tree/mine/bush = gather, tap enemy = attack
- Drag to scroll, pinch to zoom, tap the minimap to jump
- Villagers build: choose a building, tap the map, confirm with ✓; keep tapping + ✓ to place more of the same (built in order), Done to finish. Idle villagers within 8 tiles come to help; farm builders start farming when it's done
- Villagers repair: select them and tap a damaged building (a full repair costs half the building's price)
- Farms: the farmer resows an empty field for 60 wood. Each farm has an auto-resow toggle that applies to all farms touching it; new farms next to a field copy its setting
- One farmer per field; extra villagers sent to a field take the nearest free one
- Enemy behaviour (chosen at New game, switchable in the menu): ☮️ Friendly = nobody attacks automatically until you damage the enemy, and its army stays within 25% of yours (min 3); ⚔️ Aggressive = attack waves from ~7 min
- Difficulty (New game, switchable in the menu): 🙂 Easy / 😐 Normal / 😠 Hard – only changes the computer opponent: how fast its villagers gather (0.75× / 1× / 1.3×), extra start resources on Hard, how often it thinks, villager and army caps, first attack (~10 / 7 / 5½ min) and wave size and gap, and in Friendly mode how much bigger its army may get than yours. All numbers in `DIFFICULTY` (config.js). Test: `node tools/difficulty.js [minutes] [seeds…]`
- Report a problem: ☰ → ❓ Help → 🐞 Report a problem (also on the error screen). The player writes what happened; the report adds version, device, map/seed, mode, difficulty, game time, both sides' counts and the last errors. 📤 Send uses the share sheet with the save file attached (fallback: copy to clipboard)
- Deselect: ✕ in the bottom panel

## Town economy (v0.2)

- **Territory**: most buildings must stand inside your dashed border. Every finished building claims land around it (Town Center 10 + 1 per 13 residents up to +8, Storehouse 7, Chapel 5, Boundary Post 5, Tower 4, houses 3/4/5 by tier, others 3, fields 2). A Boundary Post (20 wood) can be placed next to your border. Town Centers, Storehouses and Watch Towers can be built anywhere explored.
- **Residents** move into houses while their needs are met and pay taxes (gold). Huts (4, food) → Citizen houses (8, + bread) → Townhouses (12, + cloth + chapel). No food → residents leave.
- **Production chains**: fields grow food or wheat; Mill (wheat → flour), Bakery (flour → bread), Mine (two miners dig iron, gold or stone within 5 tiles; switch in its panel if several are in reach; 1.6× faster than hand mining, iron only from mines), Toolmaker (iron + wood → tools). One worker each. Men-at-Arms and Crossbowmen need tools.
- **Supply routes**: suppliers deliver to linked buildings (field → mill → bakery, sheep farm → weaver, iron mine / lumberjack → toolmaker), linked automatically within 12 tiles and editable via 🔗 Routes. A supplier with several receivers takes turns; a load that finds its receiver full (input store 10) goes on to the storehouse. Carts fetch missing inputs from the storehouse.
- **Lumberjack Hut**: two villagers become loggers (1.5× faster, carry 15) felling trees within 6 tiles.
- **Watchmen & patrol corridors**: Watchmen (Barracks) patrol between two Watch Towers up to 20 tiles apart; while they do, a corridor 4 tiles either side of the route is your territory. It lapses 30 s after the last watchman leaves; buildings keep their own land.
- **Jobs**: villagers assigned to a field or building are locked (🔒) until released (🔓) and wear their job's clothes.
- **Map builder** (`editor.html`, linked from the menu): paint terrain and resources, set the starts, place your, enemy or unclaimed buildings (mirror on by default), undo/redo. Save a map file (`.sandtable-map.json`) or copy a map code (`STM1.…`, seed + changes, compressed); load either in New game → Map, or press ▶ Play. Unclaimed buildings are claimed by keeping a unit next to them for 5 s with no rival unit within 5 tiles; the AI claims those near its base. Format: `js/mapfile.js`.
- **Map seed**: New game has a seed field (empty = random; a number, or any word). Base corners, base resources, lakes and forests all come from the seed, mirrored for fairness. The menu shows the current map's seed.
- **Economy overview**: tap the resource bar. Per minute over the last 2 minutes: what residents want vs. what is made, and for every good how much is made and used, by whom, and how long the stock lasts (game paused while open).
- **Demolish**: building panel → 🔨 Demolish, tap again to confirm. A finished building stops working and a free villager takes it down (half its build time, more villagers are faster); refund half its cost plus stored goods when it's gone. Unfinished foundations are cancelled at once with a full refund. Your last Town Center can't be demolished.
- **Roads**: units and carts are 30% slower on open ground; roads (2 stone per tile, tap start and end; a free villager paves them, ~1.2 s per tile) give full speed, and units and carts follow them, also around bends. Ground that is walked a lot wears into a visible dirt path that grows back when unused (cosmetic). The AI paves its busiest paths.
- **Fish & meat**: Citizens and Patricians need fish or meat. Fishery at the shore: the fisher rows out by boat, fishes a spot down and moves on; fished water recovers slowly. every 3rd batch a Sheep Farm also gives an old sheep (🐏) → Butcher → 4 meat; the farm keeps making wool.
- **Territory holes**: small unclaimed pockets enclosed by one player's land are absorbed.
- **Townhouses**: Sheep Farm (wool) → Weaver (cloth); a Chapel serves houses within 10 tiles. Citizen houses become Townhouses with cloth, a chapel nearby, 40 wood and 2 tools.
- **New game**: enemy Friendly/Aggressive and goal Conquest / 100 residents / 200 residents.
- **Special sites** (v0.4, placed in the map builder under ✨ Special sites): can't be built, damaged or demolished, only claimed (5 s next to it, no rival close) and taken back (10 s). ⚓ Trade Port (must touch water): up to 2 traders buy goods for gold – each unit bought raises that good's price 2%, prices drift back by 1% every 10 s. 🏚️ Abandoned Castle: a stock of resources (size and guards set in the builder) behind neutral guards; once they are beaten and it is claimed, its cart hauls the stock home (villagers can help); empty, it stays as a ruin with its land. 🔮 School of Magic: Mages heal, Wizards cast fireballs; at most 3 magic units per side. The AI claims sites near home, clears castle guards when its army is twice their number, trades and trains magic units. Code: `js/sites.js`.
- **Walls** (v0.4, Military → Walls): drawn like roads. Palisades (2 wood/tile) are built by free villagers, stone walls (3 stone/tile) only by a Mason (Mason's Yard + one worker), who also upgrades palisades to stone and repairs stone walls. A wall crossing a road gets a gate; 1–3 touching gate tiles form one gate with shared HP, a mode (shut while enemies are near / always open for you) and a post of up to 4 soldiers (archers on the wall: +1 range, half damage; melee hold inside and sally out to 4 tiles). Own units and carts pass own gates, rivals never; attackers with no way round break through the first wall tile in their way. The AI builds a palisade ring with two gates, posts guards and upgrades it to stone. Code: `js/walls.js`; pathfinding takes the owner (`goal.owner`).
- Map builder saves files as `name-<fingerprint>.sandtable-map.json` (6 hex digits of the contents), so a changed map never gets a "(1)" copy name.
- v0.1 is kept on branch `release/v0.1`.

## Saves

Everything is stored on the device (`localStorage`), nothing goes to a server.
The game autosaves every 30 s and when the app goes to the background, rotating through 3 slots;
Continue loads the newest slot that is readable. On start it asks the browser to keep storage persistent
(`navigator.storage.persist()`). Use Menu → Export save for a backup file.
Note: on iPhone the Home Screen app and Safari have separate storage, and removing the icon deletes the saves.

## Structure

| File | Purpose |
|---|---|
| `js/config.js` | All balance numbers: units, buildings, costs, rates |
| `js/map.js` | Map generation (mirrored for fairness) and tile helpers |
| `js/path.js` | A* pathfinding |
| `js/economy.js` | Territory, residents, consumption, taxes, house upgrades |
| `js/sim.js` | Game state, commands and simulation (no DOM, runs in node too) |
| `js/sites.js` | Special sites: trade port, castle and its guards, school of magic, spells |
| `js/walls.js` | Walls, gates, gate posts, Mason |
| `js/ai.js` | Computer opponent |
| `js/render.js` | Canvas drawing, fog of war, minimap |
| `js/input.js` | Touch/mouse gestures |
| `js/tutorial.js` | Interactive tutorial: steps, guidance, card and arrow |
| `js/flowmap.js` | Production map (Help): graph from config, layout, drawing |
| `js/ui.js`, `js/main.js` | HUD, command panel, menus, save/load, game loop |
| `sw.js` | Service worker (offline cache) |

## Development

Serve the folder locally (`python3 -m http.server`) and open `http://localhost:8000`.
Headless AI-vs-AI smoke test: `node tools/headless.js [seed] [minutes]`. Unit crowding test: `node tools/crowd.js`. Farm/resow test: `node tools/farm.js`. Friendly AI + farm handover test: `node tools/peace.js`. Construction test: `node tools/build.js`. AI repair test: `node tools/airepair.js`. Town economy test: `node tools/town.js`. Production chain test: `node tools/chain.js`. Lumberjack + round-robin test: `node tools/logger.js`. Patrol corridor test: `node tools/patrol.js`. Mine test: `node tools/mine.js`. Fishery/butcher/protein/holes test: `node tools/fish.js`. Roads test: `node tools/roads.js`. Demolish test: `node tools/demolish.js`. Custom maps test: `node tools/mapfile.js`. Special sites test: `node tools/sites.js`. Walls and gates test: `node tools/walls.js`.

**When you deploy changes, bump `CACHE` in `sw.js`** (and `VERSION` in `js/main.js`). Installed copies check for a new version on start and whenever they come back to the foreground, then save and reload by themselves.

## Determinism (multiplayer groundwork, branch `mp-groundwork`)

Lockstep multiplayer needs every device to compute exactly the same game from the same commands.
- The simulation runs in fixed steps of `SIM_TICK` (1/60 s, config.js), independent of the frame rate.
- Simulation code uses `js/det.js`: `rand(state)` (seeded, state saved in `state.rng`) instead of `Math.random`, and `hyp()` (sqrt) instead of `Math.hypot`. `hypot`, `sin`, `cos`, `atan2`, `exp` and `pow` give different last bits on JavaScriptCore (iPhone) and V8 (Chrome/Android); `sqrt` and + − × ÷ don't. Rendering and UI may keep using them.
- Every player action is a command object applied by `js/commands.js` (`apply(state, { t, p, ... })`); the UI calls `issue()` and never changes the game state directly. Commands are checked against their sender (own units/buildings only).
- Tests: `node tools/lockstep.js [seed] [min] [sites]` (two AI-vs-AI games side by side, full state hash every 30 s, one game saved and loaded halfway), `node tools/lockcmd.js [seed] [min]` (a scripted player acting only through JSON commands, applied with a delay on two games), `tools/enginehash.js` (run with `node` and `bun` and diff the output: V8 vs JavaScriptCore).
- `index.html?debug` exposes the running game as `window.__st` for browser test scripts.
- The UI must never change the game state itself (in an online game only commands may): read helpers such as `routesOf` and `rates` are read-only, and HUD-only data (`seen` goods) is kept by the simulation. `tools/browser/ui-readonly-sweep.py` opens every panel and screen and checks the state hash.

## Online play (branch `mp-groundwork`)

☰ → 🌐 Play online: one player hosts and gets a 4-letter code, the other joins. The relay in `server/` (see server/README.md) sends a turn with both players' commands every 100 ms; `js/net.js` runs the turns (6 ticks each) and sends a state hash every 50 turns, which the relay compares. A dropped player reconnects on its own and gets a snapshot from the other player. In online games commands are sent to the relay; the UI predicts their result on a copy of the state (`structuredClone`) for its messages. Fog of war (`exploredBy`) is kept per player; `state.viewer` (not saved) is the player on this device. No AI, no speed control, no autosave in online games.

