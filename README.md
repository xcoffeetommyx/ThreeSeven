# Thirteen

Thirteen is a browser implementation of the Vietnamese climbing-card game
Tiến Lên. The current game is delivered as one self-contained HTML file and is
being prepared for a companion server that will support private multiplayer
tables on a LAN, through Tailscale, and eventually through an explicitly
enabled public endpoint.

## Current playable build

The first documented project artifact is [`Thirteen.html`](./Thirteen.html).
It currently includes:

- solo play against three computer opponents;
- two-to-four-player pass-and-play with private handoff screens;
- the complete card, combination, turn, scoring, and bot logic;
- room-code lobby and WebSocket client flows awaiting a companion backend;
- responsive mobile presentation, local statistics, rules, hints, and sorting.

No build step is required. Open `Thirteen.html` directly, or serve the folder
locally:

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

The first networking milestone is:

> Two browser sessions can create and join a private room, finish a valid
> round, and reconnect after a refresh without receiving another player's
> private hand.

See [`docs/current-game.md`](./docs/current-game.md) for the baseline inventory.
Protocol and server architecture documentation will be added alongside the
first server patch.

## Repository layout

```text
.
├── Thirteen.html          # Existing self-contained playable game
├── README.md
└── docs/
    └── current-game.md    # Baseline behavior and technical inventory
```

## Development principles

- Preserve the playable game while the architecture is separated in patches.
- Keep one canonical rules implementation for browser previews and server
  validation.
- Never send one player's private hand to another client.
- Keep LAN, Tailscale Serve, and Tailscale Funnel as transport/deployment
  choices over the same game protocol.
- Commit focused, verified changes with an explicit next patch.
