# Multiplayer protocol v1

This document defines the first authoritative companion-server contract. The
existing browser lobby uses compatible route and message names. Card and
combination rules live in the shared module, and authoritative match state is
implemented by the companion server. Room and match state is snapshotted to
SQLite as it changes, so reconnect storage and recovery survive a server
restart; see [`README.md`](../README.md#companion-server) for the persistence
and Docker details.

## Invariants

1. The server owns the deck, shuffle, hands, turns, pile, legal-move decisions,
   placements, and scores.
2. A client receives the public table state and only its own private hand.
3. A room code locates a room; it does not authenticate a player.
4. Each seat has an unguessable token. The token is accepted only for its room
   and browser client identifier.
5. Every gameplay action is validated against the current authoritative state.
6. Deployment over LAN, Tailscale Serve, or Tailscale Funnel does not alter the
   application protocol.

## Transport

- JSON HTTP is used to create or join a room.
- JSON messages over one WebSocket carry lobby and match state.
- The game page, API, and WebSocket should share one origin.
- Production Tailscale and public deployments use HTTPS and `wss://`.

## HTTP

### `GET /health`

Returns process health without exposing room information:

```json
{
  "ok": true,
  "service": "thirteen-server",
  "version": 1
}
```

### `POST /api/rooms`

Creates a private room and host seat.

Request:

```json
{
  "clientId": "browser-generated-stable-id",
  "name": "Player 1"
}
```

Response:

```json
{
  "ok": true,
  "roomCode": "K7P4Q",
  "seat": 1,
  "isHost": true,
  "token": "unguessable-seat-token"
}
```

### `POST /api/rooms/:code/join`

Claims the next open seat while the room is in its lobby phase.

Request and response use the same shapes as room creation, with `isHost` set to
`false`.

### `POST /api/rooms/:code/reconnect`

Recovers an existing seat using its browser client identifier and private
room-scoped token:

```json
{
  "clientId": "browser-generated-stable-id",
  "token": "previous-private-token"
}
```

The response has the normal room-session shape and includes a rotated token.
The previous token may retry this HTTP exchange until the rotated token
successfully opens a WebSocket. The successful WebSocket confirms the rotation
and invalidates the previous token. This retry window prevents a lost HTTP
response from permanently orphaning the seat.

Expected failures use an HTTP status and:

```json
{
  "ok": false,
  "error": "Human-readable explanation",
  "code": "STABLE_MACHINE_CODE"
}
```

## WebSocket

The initial compatibility endpoint is:

```text
/api/rooms/:code/ws?clientId=:clientId&token=:token
```

The token must never be written to logs or included in a broadcast.

### Server messages

#### `welcome`

Sent only to the newly authenticated socket:

```json
{
  "type": "welcome",
  "roomCode": "K7P4Q",
  "seat": 1,
  "isHost": true
}
```

#### `lobby`

Broadcast after a connection or readiness change. It contains no tokens.

```json
{
  "type": "lobby",
  "phase": "lobby",
  "roomCode": "K7P4Q",
  "you": {
    "seat": 1,
    "isHost": true,
    "ready": false
  },
  "seats": [
    {
      "seat": 1,
      "name": "Player 1",
      "ready": false,
      "connected": true,
      "host": true
    }
  ],
  "log": [
    "Player 1 created the room."
  ]
}
```

Because `you` differs for every recipient, the server constructs a separate
lobby payload for each socket rather than broadcasting one serialized object.

#### `match_state`

Sent separately to each authenticated player after a match starts and after
every accepted action:

```json
{
  "type": "match_state",
  "state": {
    "phase": "playing",
    "activeSeat": 1,
    "openingRequired": true,
    "openingCardId": "3S",
    "currentLead": null,
    "players": [
      {
        "seat": 1,
        "name": "Player 1",
        "type": "human",
        "cardCount": 13,
        "passed": false,
        "finished": false,
        "lastPlay": null,
        "score": 0
      }
    ],
    "placements": [],
    "roundOver": false,
    "lastMoveText": "Match started",
    "log": []
  },
  "hand": [
    {
      "id": "3S",
      "rank": "3",
      "suit": "S",
      "rankValue": 0
    }
  ]
}
```

`hand` is created separately for each recipient. No public player object may
contain card identities.

Each public player also carries `lastPlay`: that seat's most recent action
this round, or `null` before it has acted. It is either

```json
{ "kind": "play", "label": "Pair 9", "cards": [{ "id": "9S", "rank": "9", "suit": "S", "rankValue": 6 }] }
```

or `{ "kind": "pass", "label": "Passed", "cards": [] }`. `cards` holds only cards
that have already been played face up, so it carries no hand information.

Turns are broadcast one at a time. An accepted action is broadcast before any
bot answers it, and each bot then takes a single turn on a short timer with
its own broadcast, so every player sees each move land in order. Resolving a
chain of bot turns before broadcasting would collapse them into one state, in
which only the last move of the chain is visible and the ones before it appear
never to have happened.

#### `error`

Rejects an action without closing a healthy socket:

```json
{
  "type": "error",
  "error": "Only the host can start the match.",
  "code": "HOST_REQUIRED"
}
```

### Client messages

#### `set_ready`

```json
{
  "type": "set_ready",
  "ready": true
}
```

#### `start_match`

```json
{
  "type": "start_match"
}
```

The server will require the sender to be the host, at least two occupied seats,
and all occupied seats to be connected and ready. The server fills unoccupied
seats with bots before shuffling and dealing, preserving a four-seat table with
13 cards per seat and a guaranteed 3♠ opener.

#### `play`

```json
{
  "type": "play",
  "cardIds": ["3S", "3C"]
}
```

The server resolves identifiers against the sender's authoritative hand,
detects the combination, validates turn and pile rules, and rejects duplicate
or unknown identifiers.

#### `pass`

```json
{
  "type": "pass"
}
```

The server rejects a pass when the sender is not active or controls an open
pile.

#### `next_round`

```json
{
  "type": "next_round"
}
```

Deals the next round of a series once the current one is over. The server
requires the sender to be the host, the current round to have finished, and
every occupied seat to be connected; readiness is a lobby concept and is not
re-checked. Seats keep their running scores, so points accumulate across a
series rather than resetting, and the `round` number increments. A seat
vacated mid-series is refilled by a bot that inherits that seat's score, so
the table's totals stay consistent. The new deal reaches every player as an
ordinary `match_state`, distinguishable from an update to the current round
by its higher `round` value.

#### `leave_room`

```json
{
  "type": "leave_room"
}
```

This is an intentional departure, unlike a dropped connection. In a lobby the
seat is released and the lowest remaining seat becomes host when necessary.
During a match the departing human seat becomes a server bot.

## Reconnection and lifecycle

The browser stores the server origin, room code, client identifier, display
name, host flag, and private token in local storage. On refresh it calls the
reconnect endpoint, saves the rotated token, and opens a replacement WebSocket.
Only one socket remains active for a seat.

An unexpected disconnect preserves the human seat and authoritative hand. If
that seat is active, the match pauses until it reconnects. No other client
receives the disconnected hand.

Rooms with at least one connected human do not expire. Fully disconnected
lobby or active rooms expire after the configured abandonment period, which
defaults to 30 minutes. Completed rooms default to a 15-minute retention
period.

The raw browser-generated `clientId` is an index and must never be treated as a
secret.

## Protocol evolution

Breaking changes increment the protocol version. Additive fields may be ignored
by older clients. Server errors should include a stable machine-readable code,
while player-facing copy remains suitable for display.
