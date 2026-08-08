# Current game inventory

The playable entry point is `ThreeSeven.html`; `shared/rules.js` is the single
canonical rules implementation used by both the browser and authoritative
server.

Implemented modes are Solo, Hot Seat with one to four local humans and optional
CPUs, and authenticated room-code multiplayer with host-controlled CPU seats.
Every table has two to four total players and implements seven-card starting
hands, a shared draw stock, the four rotating suit orders,
conditional opening 7, left-of-dealer fallback, singles, same-rank pairs,
same-rank triples, four-of-a-kind bombs, exact 3-card straights, draw-one passing/reset behavior, 4/3/2/1 scoring,
four rounds, and the placement-history tiebreak.

The server provides HTTP/PWA assets, WebSocket match state, private per-seat
hands, reconnection with token rotation, zero-to-three lobby CPUs, bot takeover
after an explicit mid-match departure, and SQLite snapshots. The deployment binds only to
`127.0.0.1:4377` and is intended to be published through Tailscale Funnel.
