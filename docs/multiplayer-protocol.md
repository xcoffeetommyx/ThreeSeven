# Multiplayer protocol

Clients create or join a room over HTTP, then authenticate a WebSocket at
`/api/rooms/:code/ws` using their client ID and private token. Lobby messages
control readiness, CPU seats, and host start. The host sends `set_bot_count`
with an integer `count` from zero through the remaining seat capacity. Match
messages are `play`, `pass`, and `next_round`.

Lobby payloads include `botCount`, `maxBotCount`, and four ordered `seats`.
CPU seats have `bot: true` and are always connected and ready. The room may be
human-only. A joining human automatically lowers the configured CPU count when
needed so humans and CPUs never exceed four total seats.

The server sends each client a `match_state` object containing public state and
a separate `hand` array containing only that client's cards. Public state
includes the round (1–4), rotating `suitOrder`, `openingCardId`, dealer,
remaining stock count, turn, current lead, public player metadata, placements, scores, placement histories,
`roundOver`, `matchOver`, final standings, and shared winners.

The server validates card ownership, the active seat, conditional opening card,
legal play type, response type, bomb rules, and play strength. It deals seven cards to each
of the two to four players and keeps the remainder as a draw stock. Passing
draws one private card while stock remains. If the round's opening 7 is not in
a starting hand, the seat left of the rotating dealer leads any legal combo.
Round score and placement history carry into the next deal. `next_round` is host-only and is
rejected while a round is active or after Round 4.

Room state is snapshotted to SQLite. Reconnect rotates the bearer token but
preserves the seat and private hand. Unplayed cards from another hand are never
included in a client's projection.
