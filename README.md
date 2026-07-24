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

Rooms remain in process memory. Fully disconnected rooms expire after 30
minutes, while completed rooms expire after 15 minutes. Durable SQLite
snapshots and Docker packaging are the next deployment boundary.

Install dependencies and run it:

```bash
npm install
npm start
```

The default address is `http://127.0.0.1:4313`. Override it with `HOST` and
`PORT` environment variables.

Run the automated checks with:

```bash
npm test
```

## Repository layout

```text
.
├── Thirteen.html          # Playable browser entry point
├── README.md
├── docs/
│   ├── current-game.md    # Baseline behavior and technical inventory
│   └── multiplayer-protocol.md
├── shared/
│   └── rules.js           # Canonical browser/server card rules
├── server/
│   └── src/               # Companion HTTP/WebSocket server
└── test/                  # Server and room privacy tests
```

## Development principles

- Preserve the playable game while the architecture is separated in patches.
- Keep one canonical rules implementation for browser previews and server
  validation.
- Never send one player's private hand to another client.
- Keep LAN, Tailscale Serve, and Tailscale Funnel as transport/deployment
  choices over the same game protocol.
- Commit focused, verified changes with an explicit next patch.
