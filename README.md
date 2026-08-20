# 3s & 7s

3s & 7s is a browser-based climbing card game for two to four players. This
project was forked locally from the Thirteen architecture, but it has its own
rules engine, branding, tests, SQLite data, Docker image, container port, and
Tailscale/Funnel endpoint.

## Game rules

A match is scheduled for four rounds, with the mercy rule able to end it after
Round 3. The full 52-card deck is dealt among the
players seated; no Jokers are used. Players finish a round in the order they
empty their hands and score 4, 3, 2, or 1 point for 1st through 4th place.

Card rank is `2 < 3 < 4 < 5 < 6 < 7 < 8 < 9 < 10 < J < Q < K < A`.
The legal plays are:

- one single;
- one pair of the same rank;
- three cards of the same rank (a triple);
- all four cards of the same rank (a four-of-a-kind bomb);
- exactly three consecutive ranks (a 3-card straight).

A four-of-a-kind bomb can be played against any combination and beats it. Once
a bomb is on the pile, only a four of a kind with a higher rank can beat it.
All other responses must be the same play type and must beat the current play.
Rank is compared first. Equal-rank singles and pairs use the current suit order;
a pair's strongest contained suit represents it. Equal-rank straights use the
suit of their highest card. Passing lasts only for the current trick. Once all
other active players pass, the last player to play wins the trick and leads a
new free play. If that player has gone out, leadership moves to the next active
player.

| Round | Suits, low to high | Required opening card |
| --- | --- | --- |
| 1 | Spades, Clubs, Diamonds, Hearts | 7♠ |
| 2 | Hearts, Spades, Clubs, Diamonds | 7♥ |
| 3 | Diamonds, Hearts, Spades, Clubs | 7♦ |
| 4 | Clubs, Diamonds, Hearts, Spades | 7♣ |

The holder of the listed 7 leads, and their opening play must contain that
card. After Round 3, the mercy rule ends the match immediately when one player
is guaranteed to remain the sole winner across every possible Round 4 result.
Otherwise, total points after Round 4 determine the winner. A tie is broken by
most 1st-place finishes, then most 2nds, then most 3rds. A complete remaining
tie is shared.

The optional Double or Nothing house rule can be enabled in Settings before a
match. When mercy would apply, the guaranteed leader may take the win or wager
all points earned through Round 3 and play Round 4. Winning Round 4 earns an
equal number of bonus points; losing transfers the wager to that round's
winner. Normal Round 4 placement points are still awarded.

## Play modes

- Solo: one player and three local bots.
- Hot Seat: one to four people sharing one device, with private handoff screens
  and optional CPUs filling the table up to four total players.
- Friends: one to four authenticated browser clients in a private room-code
  lobby. The host may select zero to three CPU seats within the four-player
  limit. The server owns shuffling, hands, turn validation, placements, score,
  reconnect credentials, and mercy-aware round progression.

## Run locally

Node.js 22.5 or newer is required.

```bash
npm ci
npm start
```

Open `http://127.0.0.1:4377`. Run all automated checks with `npm test`.

## Docker

The deployment is intentionally separate from Thirteen:

- Compose service: `three-seven`
- Image: `three-seven-server:latest`
- Loopback port: `127.0.0.1:4377`
- Database: `/data/three-seven.sqlite3`
- Named volume: `three-seven-data`

Build and start it:

```bash
docker compose up --build -d
docker compose ps
curl --fail http://127.0.0.1:4377/health
```

The port is bound to loopback, so Docker does not expose it directly to the
LAN or internet. SQLite state survives container recreation in the named
volume.

## Tailscale Funnel

The host's installed Tailscale CLI supports forwarding a local port directly.
This host already uses 443 for Thirteen and 8443 for another private service,
so 3s & 7s uses Funnel's public HTTPS port 10000:

```bash
sudo systemctl enable --now tailscaled
tailscale status
tailscale funnel --bg --https=10000 4377
tailscale funnel status
```

Share the configured Funnel address privately with friends who need access.
They do not need Tailscale accounts or the Tailscale client. WebSocket room
traffic uses the same origin and is proxied automatically.

Funnel must be authorized for this node by the tailnet policy/admin console.
To remove only this endpoint without disturbing Thirteen, run
`tailscale funnel --https=10000 off`.

## Persistence and privacy

Room and match snapshots are written to SQLite after meaningful state changes.
An in-progress match can survive a graceful server/container restart. Each
client receives public table data plus only its own private hand. Reconnects
rotate the private token; another player's unplayed cards and credentials are
never included in table broadcasts.

## Repository layout

```text
ThreeSeven.html             browser app and local modes
shared/rules.js             canonical browser/server rule implementation
shared/card-presentation.js reusable adaptive fan geometry and hit testing
server/src/                 HTTP, WebSocket, room, match, and SQLite services
test/                       rules, browser, server, privacy, and restart tests
assets/brand-icon.svg       source artwork for the PWA icon set
icons/                      generated install and favicon assets
Dockerfile
docker-compose.yml
manifest.json
sw.js
```

The player hand uses presentation-only fan geometry derived from the available
width, card size, and hand count. Cards keep their rules-owned IDs and existing
selection behavior; the shared presentation helper only calculates position,
rotation, overlap density, focus offset, and pointer targeting. This keeps the
prototype independent from the 3s & 7s rules and suitable for later Cardcade
evaluation without introducing Cardcade platform code into this repository.
