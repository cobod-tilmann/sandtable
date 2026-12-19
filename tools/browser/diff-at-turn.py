import asyncio, json
from playwright.async_api import async_playwright
exec(open(__file__.replace('diff-at-turn.py', 'twoplayers.py')).read().split('async def main')[0])   # helpers: newpage, ev, tap_world
STOP = """(X)=>{const r=__st.mp.runner,orig=r.advance.bind(r); r.advance=(s)=>{let n=0; while(r.next<X&&n<12){const k=orig(1/60,1); if(!k)break; n+=k} return n}}"""
def walk(x,y,path,out):
    if len(out)>15: return
    if type(x)!=type(y): out.append(f'{path}: type {type(x).__name__} vs {type(y).__name__}'); return
    if isinstance(x,dict):
        for k in sorted(set(x)|set(y)):
            if k not in x or k not in y: out.append(f'{path}.{k}: only in {"host" if k in x else "guest"} = {str(x.get(k, y.get(k)))[:80]}'); continue
            walk(x[k],y[k],path+'.'+k,out)
    elif isinstance(x,list):
        if len(x)!=len(y): out.append(f'{path}: len {len(x)} vs {len(y)}'); return
        for i,(u,v) in enumerate(zip(x,y)): walk(u,v,f'{path}[{i}]',out)
    elif x!=y: out.append(f'{path}: {str(x)[:70]} vs {str(y)[:70]}')
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
        h = await newpage(b,'host'); g = await newpage(b,'guest')
        await h.click('button[data-a=online]'); await h.fill('#mp-url','ws://localhost:8787'); await h.click('button[data-a=host]'); await h.wait_for_timeout(600)
        code=(await h.locator('.mp-code').inner_text()).strip()
        await g.click('button[data-a=online]'); await g.fill('#mp-url','ws://localhost:8787'); await g.fill('#mp-code',code); await g.click('button[data-a=join]'); await g.wait_for_timeout(1200)
        steps = []
        for pg in (h, g):
            tc = await ev(pg, "(()=>{const s=__st.state,t=s.ents.find(e=>e.type==='towncenter'&&e.owner===__st.ME);return [t.tx+t.size/2,t.ty+t.size/2]})()")
            await tap_world(pg, *tc)
        X = max(await ev(h,'__st.mp.runner.next'), await ev(g,'__st.mp.runner.next')) + 20
        for pg in (h, g): await ev(pg, STOP.replace('(X)=>','(()=>{const X=%d;' % X)[:-1] + '})()' if False else f"({STOP})({X})")
        await h.wait_for_timeout(3000)
        js = "(async()=>{const S=await import('./js/sim.js'); return [__st.mp.runner.next, S.serialize(__st.state)]})()"
        (th, a), (tg, c) = await ev(h, js), await ev(g, js)
        out=[]; walk(json.loads(a), json.loads(c), '', out)
        print('after tapping the town centers: stopped at turns', th, tg, '| differences:', len(out)); print('\n'.join(out[:15]))
        await b.close()
asyncio.run(main())
