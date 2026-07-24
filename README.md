# Thirteen

Thirteen is a browser implementation of the Vietnamese climbing-card game
Tiến Lên. The current game is delivered as an HTML entry point with a shared
rules module and is being prepared for a companion server that will support
private multiplayer tables on a LAN, through Tailscale, and eventually through
an explicitly enabled public endpoint.

## Current playable build

The first documented project artifact is [`Thirteen.html`](./Thirteen.html).
It loads [`shared/rules.js`](./shared/rules.js), which is usable by both a
classic browser script and the Node server. The playable build currently
includes:

- solo play against three computer opponents;
- two-to-four-player pass-and-play with private handoff screens;
- the complete card, combination, turn, scoring, and bot logic;
- room-code lobby and WebSocket client flows awaiting a companion backend;
- responsive mobile presentation, local statistics, rules, hints, and sorting.

No build step is required. Keep the repository files together and open
`Thirteen.html` directly, or serve the folder locally:

```bash
python3 -m http.server 8080
```

Then visit `http://127.0.0.1:8080/Thirteen.html`.

## Project direction

The companion server will be authoritative: it will shuffle and deal cards,
validate every move, expose only public table state plus each connected
player's private hand, and support reconnection. The browser will remain
responsible for presentation and may evaluate a selection locally for immediate
feedback, but the server will make the final decision.

The first networking milestone is now covered by automated engine, browser,
and two-client integration tests:

> Two browser sessions can create and join a private room, finish a valid
> round, and reconnect after a refresh without receiving another player's
> private hand.

See [`docs/current-game.md`](./docs/current-game.md) for the baseline inventory.
See [`docs/multiplayer-protocol.md`](./docs/multiplayer-protocol.md) for the
authoritative protocol and privacy invariants.

## Companion server

The first server patch implements static game delivery, health reporting,
private room creation and joining, authenticated WebSocket lobby connections,
readiness, and host/start validation. The server now also owns the shuffle,
deal, private hands, play/pass validation, pile control, bot turns, placements,
and scoring. Two to four connected people may start; server bots fill the
remaining seats so every match retains the existing four-seat, 13-card rules.

The browser persists a room-scoped session, automatically recovers the same
seat and private hand after refresh, and saves the rotated credential before
opening the replacement WebSocket. Unexpected disconnects pause at the human
seat. Voluntary lobby departures free their seat; voluntary mid-match
departures become bots so the table can continue.

Every room and in-progress match is snapshotted to a SQLite database (via
Node's built-in `node:sqlite`) on each meaningful change. On startup the
server restores unexpired rooms and matches from that database, so an
in-progress game survives a process restart; reconnecting players use the
normal reconnect endpoint to recover their seat and private hand. A graceful
shutdown (`SIGINT`/`SIGTERM`) marks every seat disconnected, writes a final
snapshot, and closes the database cleanly before the process exits. Fully
disconnected rooms still expire after 30 minutes, and completed rooms after
15 minutes; expired rooms are dropped from the database as well as memory.

Install dependencies and run it:

```bash
npm install
npm start
```

The default address is `http://127.0.0.1:4313`. Override it with `HOST` and
`PORT` environment variables. The SQLite file defaults to `data/thirteen.sqlite3`
in the repository root; override its location with the `DB_FILE` environment
variable. `node:sqlite` is an experimental Node API, so `npm start` and
`npm test` pass `--experimental-sqlite`; the flag is a no-op on Node versions
where it has already been stabilized.

Run the automated checks with:

```bash
npm test
```

### Docker

The server has no native dependencies, so the image is a plain `node:22-slim`
build with `npm ci --omit=dev`. It runs as a non-root user and stores its
SQLite database on a `/data` volume so state survives container recreation:

```bash
docker compose up --build
```

The published port is bound to `127.0.0.1` only
(`127.0.0.1:4313:4313` in [`docker-compose.yml`](./docker-compose.yml)), so
the container is reachable at `http://127.0.0.1:4313` from the host itself
but not from your LAN or the open internet. The only intended way in is
Tailscale (see below). The database persists to `/data/thirteen.sqlite3` in
the named `thirteen-data` volume, so restarting or recreating the container
restores every unexpired room and match. Override `HOST`, `PORT`, or
`DB_FILE` via the `environment:` block in
[`docker-compose.yml`](./docker-compose.yml) if needed.

### Exposing it with Tailscale Funnel

This is the supported way to reach the server from outside the host machine.
Tailscale terminates HTTPS and proxies straight to the container over
loopback, so nothing in this repo needs its own TLS setup:

```bash
tailscale funnel --bg 4313
```

That forwards `[FUNNEL ADDRESS REDACTED]` to
`http://127.0.0.1:4313`, including WebSocket upgrades. Check
`tailscale funnel status` to confirm it's active, and `tailscale funnel --help`
for the exact flags on your installed version (Funnel's CLI has changed
across releases). Funnel must be enabled for the node in your tailnet's admin
console before this works — see the [Tailscale Funnel
docs](https://tailscale.com/kb/1223/funnel) if it isn't already.

Players on your tailnet only (no public exposure) can use
`tailscale serve --bg https / http://127.0.0.1:4313` instead — same HTTPS
termination, but reachable only from other devices on your tailnet.

## Progressive Web App

The companion server serves a complete, installable app shell: a
[`manifest.json`](./manifest.json), a [`sw.js`](./sw.js) service worker, and a
brand icon set under [`icons/`](./icons). A player who opens the Funnel URL
gets an install prompt (Android/desktop Chrome) or can use "Add to Home
Screen" (iOS Safari) to get a standalone app with no browser chrome, its own
home-screen icon, and a locked portrait orientation.

The service worker precaches the static shell (`Thirteen.html`,
`shared/rules.js`, the manifest, and the icon set) and serves it network-first
with a cache fallback, so Solo and Hot Seat remain playable offline; it never
intercepts `/api/*` or `/health`, so multiplayer traffic always hits the
network. It updates in the background on every online load and never forces a
mid-session reload.

Because the manifest's `start_url` and `scope` are both `/`, and the service
worker registers at `/sw.js`, the app must be installed from the same origin
that serves the game — the Funnel URL — not from a separately hosted copy
such as GitHub Pages. This also happens to be a requirement, not just a
convenience: the install prompt only appears on HTTPS (or `localhost`), and
the client already speaks `wss://` automatically whenever it's loaded over
`https://`, so no client configuration is needed beyond installing from the
Funnel URL itself.

## Repository layout

```text
.
├── Thirteen.html          # Playable browser entry point
├── manifest.json          # PWA manifest
├── sw.js                  # Service worker (offline shell, network-first)
├── favicon.ico
├── icons/                 # PWA + favicon icon set
├── README.md
├── Dockerfile
├── docker-compose.yml
├── docs/
│   ├── current-game.md    # Baseline behavior and technical inventory
│   └── multiplayer-protocol.md
├── shared/
│   └── rules.js           # Canonical browser/server card rules
├── server/
│   └── src/               # Companion HTTP/WebSocket server, SQLite persistence
└── test/                  # Server, room, and restart/persistence tests
```

## Development principles

- Preserve the playable game while the architecture is separated in patches.
- Keep one canonical rules implementation for browser previews and server
  validation.
- Never send one player's private hand to another client.
- Keep LAN, Tailscale Serve, and Tailscale Funnel as transport/deployment
  choices over the same game protocol.
- Commit focused, verified changes with an explicit next patch.
