# Sandtable relay

The multiplayer server. It doesn't run the game: it keeps rooms with 4-letter invite codes and every 100 ms
sends both players one numbered *turn* with all commands it received since the last one. Both phones run the
same turns at the same simulation tick, so their games stay identical (lockstep). Protocol: see the top of
`relay.js`.

Bandwidth is tiny (a few hundred bytes per second per player plus the ~70 kB start state once), so the
smallest VPS is plenty, and it can share the machine with other things.

## Run locally

```
cd server
npm install
PORT=8787 node relay.js
```

Serve the game from the repo root (e.g. `python3 -m http.server 8765`) and open
`http://localhost:8765/` in two browser windows: ☰ → 🌐 Play online → server `ws://localhost:8787` →
Host in one, Join with the code in the other. On a phone in the same Wi-Fi use the computer's address,
e.g. `http://192.168.1.20:8765/` – the server field then defaults to `ws://192.168.1.20:8787`.

## On a VPS (later)

The game on GitHub Pages is served over https, so the browser only allows a secure `wss://` connection:
the relay needs a domain (or subdomain) and TLS. Simplest: Caddy in front (gets the certificate itself).

1. Node 18+ and the files of this folder on the server, `npm install --omit=dev`.
2. Keep it running with systemd (`/etc/systemd/system/sandtable-relay.service`):
   ```
   [Service]
   WorkingDirectory=/opt/sandtable-relay
   ExecStart=/usr/bin/node relay.js
   Environment=PORT=8787
   Restart=always
   User=www-data
   [Install]
   WantedBy=multi-user.target
   ```
3. Caddy (`/etc/caddy/Caddyfile`):
   ```
   relay.example.com {
     reverse_proxy localhost:8787
   }
   ```
4. In the game: server `wss://relay.example.com`. Opening `https://relay.example.com` in a browser should
   show "Sandtable relay · 0 room(s)".

## Tests

- `node tools/netplay.js [minutes] [seed]` – the relay and two clients in one process (bots on both sides,
  a dropped connection and rejoin, desync check, final state compared).
- `tools/browser/twoplayers.py` – two real browser windows against a running relay (`PORT=8787`) and a
  local web server on 8765 (Playwright + Chrome).
