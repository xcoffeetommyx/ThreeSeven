import assert from 'node:assert/strict';
import test from 'node:test';
import rules from '../shared/rules.js';
import { MatchEngine } from '../server/src/match-engine.js';
import { RoomError } from '../server/src/room-store.js';

const { getLegalMoves } = rules;
const human = (seat, name) => ({ seat, name });
const identityShuffle = deck => deck.slice();

test('deals a four-seat table and fills open seats with server bots', () => {
  const engine = new MatchEngine({ shuffleDeck: identityShuffle });
  const match = engine.createMatch([
    human(1, 'Host'),
    human(2, 'Guest')
  ]);

  assert.equal(match.players.length, 4);
  assert.deepEqual(match.players.map(player => player.type), ['human', 'human', 'bot', 'bot']);
  assert.ok(match.players.every(player => player.hand.length === 13));
  assert.equal(match.activeSeat, 1);
  assert.equal(match.openingRequired, true);
  assert.ok(match.players[0].hand.some(card => card.id === '3S'));
});

test('private projections contain only the requesting human hand', () => {
  const engine = new MatchEngine({ shuffleDeck: identityShuffle });
  const match = engine.createMatch([
    human(1, 'Host'),
    human(2, 'Guest')
  ]);
  const view = engine.viewFor(match, 1, new Map([[1, true], [2, true]]));
  const serialized = JSON.stringify(view);
  const guestCardIds = match.players[1].hand.map(card => card.id);

  assert.equal(view.hand.length, 13);
  assert.ok(view.hand.every(card => card.suit === 'S'));
  assert.ok(view.state.players.every(player => !Object.hasOwn(player, 'hand')));
  for (const cardId of guestCardIds) {
    assert.equal(serialized.includes(`"${cardId}"`), false, `Leaked guest card ${cardId}`);
  }
});

test('rejects out-of-turn, unowned, invalid-opening, and open-pile pass actions', () => {
  const engine = new MatchEngine({ shuffleDeck: identityShuffle });
  const match = engine.createMatch([
    human(1, 'One'),
    human(2, 'Two'),
    human(3, 'Three'),
    human(4, 'Four')
  ]);

  assertRoomError(() => engine.play(match, 2, ['3C']), 'NOT_YOUR_TURN');
  assertRoomError(() => engine.play(match, 1, ['3C']), 'CARD_NOT_OWNED');
  assertRoomError(() => engine.play(match, 1, ['4S']), 'OPENING_CARD_REQUIRED');
  assertRoomError(() => engine.pass(match, 1), 'CANNOT_PASS_OPEN_PILE');

  engine.play(match, 1, ['3S']);
  assert.equal(match.openingRequired, false);
  assert.equal(match.activeSeat, 2);
  assert.equal(match.currentLead.cards[0].id, '3S');
});

test('runs consecutive bot turns until control returns to a human', () => {
  const engine = new MatchEngine({ shuffleDeck: identityShuffle });
  const match = engine.createMatch([
    human(1, 'Host'),
    human(2, 'Guest')
  ]);

  engine.play(match, 1, ['3S']);
  engine.play(match, 2, ['3C']);
  assert.equal(match.players.find(player => player.seat === match.activeSeat).type, 'bot');

  engine.runBots(match);

  assert.ok(match.roundOver ||
    match.players.find(player => player.seat === match.activeSeat).type === 'human');
  assert.ok(match.log.some(entry => entry.startsWith('Linh:') || entry.startsWith('Bao:')));
});

test('voluntary mid-match departure converts the human seat to a bot', () => {
  const engine = new MatchEngine({ shuffleDeck: identityShuffle });
  const match = engine.createMatch([
    human(1, 'Host'),
    human(2, 'Leaving Player')
  ]);

  assert.equal(engine.replaceWithBot(match, 2), true);
  const replacement = match.players.find(player => player.seat === 2);
  assert.equal(replacement.type, 'bot');
  assert.equal(replacement.style, 'steady');
  assert.match(replacement.name, /Leaving Player · Bot/);
  assert.equal(replacement.hand.length, 13);
});

test('can complete a deterministic authoritative round and assign every placement', () => {
  const engine = new MatchEngine({ shuffleDeck: identityShuffle });
  const match = engine.createMatch([
    human(1, 'One'),
    human(2, 'Two'),
    human(3, 'Three'),
    human(4, 'Four')
  ]);

  let actions = 0;
  while (!match.roundOver && actions < 500) {
    const player = match.players.find(candidate => candidate.seat === match.activeSeat);
    const currentCombo = match.currentLead && match.currentLead.combo;
    const moves = getLegalMoves(player.hand, currentCombo, match.openingRequired);
    if (moves.length) {
      const move = moves.find(candidate => candidate.count === player.hand.length) || moves[0];
      engine.play(match, player.seat, move.cards.map(card => card.id));
    } else {
      engine.pass(match, player.seat);
    }
    actions += 1;
  }

  assert.equal(match.roundOver, true);
  assert.equal(match.phase, 'complete');
  assert.equal(match.placements.length, 4);
  assert.equal(new Set(match.placements).size, 4);
  assert.deepEqual(
    match.placements.map(seat => match.players.find(player => player.seat === seat).score),
    [3, 1, 0, -2]
  );
  assert.ok(actions < 500);
});

function assertRoomError(action, code) {
  assert.throws(
    action,
    error => error instanceof RoomError && error.code === code
  );
}
