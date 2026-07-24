# Existing game baseline

This document records the state of `Thirteen.html` before the companion-server
architecture is introduced. It is an inventory, not a claim that every planned
network feature is backed by a deployed service.

## Artifact

- **Entry point:** `Thirteen.html`
- **Delivery:** self-contained HTML, CSS, and JavaScript
- **Build step:** none
- **Primary target:** portrait mobile browsers
- **Visual direction:** dark emerald felt, warm black surround, brass accents,
  and ivory playing cards

## Play modes

### Solo

- One human player and three computer opponents.
- Computer opponents use distinct play-style labels.
- Hints, three hand-sorting modes, passing, scoring, round results, and
  persistent solo statistics are available.

### Hot Seat

- Two to four local people can share one device.
- Empty seats are filled by computer opponents.
- A handoff screen hides the table and hand between human turns.
- Local player names can be configured before a round.

### Private rooms

The browser already contains presentation and client behavior for:

- creating and joining room-code lobbies;
- player names, seats, readiness, and host start control;
- HTTP room requests and a WebSocket match connection;
- private hands, public card counts, play/pass actions, hints, scores, and
  reconnect-oriented client identity.

These flows require a companion server and should be treated as an interface
prototype until the protocol and authoritative backend are implemented and
verified.

## Rules represented in the current game

- Ranks ascend from 3 through 2.
- Suit order is spades, clubs, diamonds, hearts.
- The opening play must include the 3 of spades.
- Singles, pairs, triples, straights, four-of-a-kind, and consecutive-pair runs
  are recognized.
- Players who pass wait until the active pile clears.
- Bomb combinations can beat qualifying 2 plays.
- Straights and consecutive-pair runs do not include 2s.
- Placement awards are currently +3, +1, 0, and -2.

Before server extraction, these behaviors will be captured in automated rules
tests so that moving authority out of the page does not silently alter play.

## Local persistence

Browser `localStorage` currently retains:

- solo rounds, wins, best streak, and current streak;
- a multiplayer client identifier;
- the multiplayer display name;
- an optional multiplayer backend URL.

The future server will use a private reconnect token rather than treating the
browser-generated client identifier as sufficient authentication.

## Known architectural boundary

Game rules, state transitions, bot decisions, networking, templates, and
presentation currently live inside the same HTML script. The migration will
therefore proceed incrementally:

1. Specify the authoritative server protocol and invariants.
2. Capture rule behavior with tests.
3. Move pure rules into a reusable module.
4. Make the browser consume that module without changing solo play.
5. Implement the server against the same module.
6. Add room lifecycle, private views, reconnection, persistence, and deployment.

## Baseline preservation

The HTML artifact should remain directly playable throughout the early
migration. A patch that changes architecture must include verification that
solo and Hot Seat entry flows still load, unless the patch explicitly documents
a temporary boundary approved in advance.
