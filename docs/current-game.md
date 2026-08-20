# Current game inventory

The playable entry point is `ThreeSeven.html`; `shared/rules.js` is the single
canonical rules implementation used by both the browser and authoritative
server.

The client renders the player's standard cards as a responsive physical fan.
`shared/card-presentation.js` is a presentation-only geometry helper shared by
local and network views; it does not interpret legal plays or mutate game
state. The fan preserves full-size cards, tightens overlap for large hands,
raises selected cards, fully exposes the focused card, and maps pointer input
back to calculated card anchors so overlapping neighbors remain selectable.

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
