import asyncio, json
from playwright.async_api import async_playwright
SWEEP = r"""(async()=>{
  const S = await import('./js/sim.js'), A = await import('./js/ai.js'), MF = await import('./js/mapfile.js'), D = await import('./js/det.js'), C = await import('./js/config.js');
  // a map with every special site, both sides played by the AI for 20 min
  const m = MF.fromSeed(3);
  m.buildings.push({type:'castle',owner:-1,tx:29,ty:33,opts:{guards:0,stock:'small'}},{type:'magicschool',owner:-1,tx:19,ty:42},{type:'castle',owner:-1,tx:32,ty:28,opts:{guards:0,stock:'small'}},{type:'magicschool',owner:-1,tx:42,ty:19});
  const s = S.newGame(undefined, { aiMode:'aggressive', mapData: m });
  const ai = [null,null];
  for (let i = 0; i < 20*60*20; i++) { for (const p of [0,1]) { s.ai = ai[p]; A.aiUpdate(s, p, 0.05); ai[p] = s.ai; } S.update(s, 0.05); if (s.winner >= 0) break; }
  s.ai = ai[1]; s.winner = -1;
  __st.startGame(s); __st.stop();
  s.explored.fill(1);
  const h = () => D.fnv(S.serialize(__st.state));
  const bad = [];
  const check = (what, f) => { const a = S.serialize(__st.state); try { f(); } catch (e) { bad.push(what + ' threw ' + e.message); return; } const b = S.serialize(__st.state); if (a !== b) {
      const x = JSON.parse(a), y = JSON.parse(b); const diffs = [];
      const walk = (u, v, p) => { if (diffs.length > 3) return; if (JSON.stringify(u) === JSON.stringify(v)) return; if (u && v && typeof u === 'object' && typeof v === 'object') { for (const k of new Set([...Object.keys(u), ...Object.keys(v)])) walk(u[k], v[k], p + '.' + k); } else diffs.push(p + ': ' + JSON.stringify(u) + ' → ' + JSON.stringify(v)); };
      walk(x, y, ''); bad.push(what + ' changed the game: ' + diffs.join(' | ')); } };
  const types = {};
  for (const e of __st.state.ents.filter(e => !e.dead)) {
    types[e.type] = (types[e.type] || 0) + 1;
    if (types[e.type] > 3) continue;
    check(`panel of ${e.owner === 0 ? 'own' : 'other'} ${e.type}`, () => { __st.select([e.id]); __st.buildPanel(); });
  }
  // several villagers together, several soldiers together
  check('panel of all own units', () => { __st.select(__st.state.ents.filter(e => e.owner === 0 && e.kind === 'u').map(e => e.id)); __st.buildPanel(); });
  check('economy overview', () => __st.openEconomy());
  check('production map', () => __st.openFlowMap());
  check('report text', () => __st.reportText('x'));
  return { checked: Object.keys(types).length + ' entity types (' + __st.state.ents.length + ' entities)', types: Object.entries(types).map(([k,v]) => k + ' ' + v).join(', '), bad };
})()"""
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
        pg = await (await b.new_context(viewport={'width':390,'height':844})).new_page(); errs=[]
        pg.on('pageerror', lambda e: errs.append(str(e)))
        await pg.goto('http://localhost:8765/?debug'); await pg.wait_for_timeout(500)
        r = await pg.evaluate(SWEEP)
        print(r['checked']); print(r['types']); print('UI calls that changed the game:', len(r['bad'])); print('\n'.join(r['bad']))
        print('page errors', errs)
        await b.close()
asyncio.run(main())
