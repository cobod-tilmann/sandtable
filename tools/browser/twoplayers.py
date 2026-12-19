import asyncio, json, sys
from playwright.async_api import async_playwright
URL='http://localhost:8765/?debug'
async def newpage(b, name):
    ctx = await b.new_context(viewport={'width':390,'height':844}, device_scale_factor=2, has_touch=True, is_mobile=True)
    pg = await ctx.new_page(); pg.errs=[]; pg.name=name; pg.ctx=ctx
    pg.on('pageerror', lambda e: pg.errs.append(str(e)))
    pg.on('console', lambda m: m.type=='warning' and pg.errs.append('console: '+m.text))
    await pg.goto(URL); await pg.wait_for_timeout(500)
    return pg
async def ev(pg, js): return await pg.evaluate(js)
async def tap_world(pg, wx, wy):
    # move the camera so the spot is in the middle, then tap it
    sc = await ev(pg, f"(()=>{{const c=__st.cam,p=__st.toScreen({wx},{wy}); c.x+=(p[0]-195)/c.z; c.y+=(p[1]-380)/c.z; return __st.toScreen({wx},{wy})}})()")
    await pg.wait_for_timeout(120)
    await pg.mouse.click(sc[0], sc[1]); await pg.wait_for_timeout(250)
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
        host = await newpage(b, 'host'); guest = await newpage(b, 'guest')
        # host: menu → Play online → server → Host
        await host.click('button[data-a=online]'); await host.wait_for_timeout(200)
        await host.fill('#mp-url', 'ws://localhost:8787')
        await host.screenshot(path='/tmp/online.png')
        await host.click('button[data-a=host]'); await host.wait_for_timeout(800)
        code = (await host.locator('.mp-code').inner_text()).strip()
        await host.screenshot(path='/tmp/hostwait.png')
        print('host got code', code)
        # guest: join
        await guest.click('button[data-a=online]'); await guest.wait_for_timeout(200)
        await guest.fill('#mp-url', 'ws://localhost:8787'); await guest.fill('#mp-code', code.lower())
        await guest.click('button[data-a=join]'); await guest.wait_for_timeout(1500)
        for pg in (host, guest):
            print(pg.name, 'ME', await ev(pg, '__st.ME'), '| badge', await ev(pg, "(document.getElementById('mp-badge')||{}).textContent"), '| turn', await ev(pg, '__st.mp.runner.next'))
        # each player: tap own town center, train a villager through the panel button
        for pg in (host, guest):
            tc = await ev(pg, "(()=>{const s=__st.state,t=s.ents.find(e=>e.type==='towncenter'&&e.owner===__st.ME);return [t.tx+t.size/2,t.ty+t.size/2]})()")
            await tap_world(pg, *tc)
            await pg.locator('#panel button', has_text='Villager').first.click(); await pg.wait_for_timeout(150)
        # each player: tap a villager, then the nearest tree (gather by tapping)
        for pg in (host, guest):
            v = await ev(pg, "(()=>{const u=__st.state.ents.find(e=>e.type==='villager'&&e.owner===__st.ME&&!e.task);__st.vid=u.id;return [u.x,u.y]})()")
            await tap_world(pg, *v)
            t = await ev(pg, """(()=>{const s=__st.state,u=s.byId.get(__st.vid);let best,bd=1e9;for(let y=0;y<s.map.h;y++)for(let x=0;x<s.map.w;x++)if(s.map.res[y*s.map.w+x]===1&&s.explored[y*s.map.w+x]){const d=Math.hypot(x-u.x,y-u.y);if(d<bd){bd=d;best=[x+0.5,y+0.5]}}return best})()""")
            await tap_world(pg, *t)
        await host.wait_for_timeout(1500)
        for pg in (host, guest):
            print(pg.name, 'TC queue (both players):', await ev(pg, "__st.state.ents.filter(e=>e.type==='towncenter').map(t=>t.owner+':'+t.queue.length).join(' ')"),
                  '| gathering:', await ev(pg, "__st.state.ents.filter(e=>e.type==='villager'&&e.task&&e.task.k==='gather').map(e=>e.owner).join(',')"))
        # both place a house via the build path (issue, as the build menu does)
        for pg in (host, guest):
            r = await ev(pg, """(()=>{const s=__st.state,t=s.ents.find(e=>e.type==='towncenter'&&e.owner===__st.ME),v=s.ents.filter(e=>e.type==='villager'&&e.owner===__st.ME)[2];
              for(let r=3;r<10;r++)for(let dy=-r;dy<=r;dy++)for(let dx=-r;dx<=r;dx++){const res=__st.issue({t:'place',type:'house',tx:t.tx+dx,ty:t.ty+dy,ids:[v.id]});if(res&&res.ok)return 'predicted ok at '+(t.tx+dx)+','+(t.ty+dy)}return 'no spot'})()""")
            print(pg.name, 'house:', r)
        await host.wait_for_timeout(20000)
        await host.screenshot(path='/tmp/mp_host.png'); await guest.screenshot(path='/tmp/mp_guest.png')
        for pg in (host, guest):
            print(pg.name, await ev(pg, "(()=>{const s=__st.state;return `t=${s.time.toFixed(1)} turn ${__st.mp.runner.next} | houses ${s.ents.filter(e=>e.type==='house').map(h=>h.owner+(h.done?'✓':'…')).join(' ')} | villagers P0 ${s.ents.filter(e=>e.type==='villager'&&e.owner===0).length} P1 ${s.ents.filter(e=>e.type==='villager'&&e.owner===1).length} | wood P0 ${Math.floor(s.players[0].res.wood)} P1 ${Math.floor(s.players[1].res.wood)}`})()"))
        # guest goes offline for 6 s
        print('dropping the guest connection …')
        await ev(guest, '__st.mp.net.drop()'); await guest.wait_for_timeout(300)
        print('host badge while guest is away:', await ev(host, "document.getElementById('mp-badge').textContent"))
        await guest.screenshot(path='/tmp/mp_guest_offline.png')
        await guest.wait_for_timeout(12000)
        print('host badge after:', await ev(host, "document.getElementById('mp-badge').textContent"), '| guest badge:', await ev(guest, "document.getElementById('mp-badge').textContent"))
        hh = dict(await ev(host, '__st.mp.net.hashes')); hg = dict(await ev(guest, '__st.mp.net.hashes'))
        common = sorted(set(hh) & set(hg))
        same = [t for t in common if hh[t]==hg[t]]
        print(f'hash checkpoints in common: {len(common)}, identical: {len(same)}', common[:3], '…', common[-3:])
        for pg in (host, guest): print(pg.name, 'errors:', pg.errs)
        await b.close()
asyncio.run(main())
