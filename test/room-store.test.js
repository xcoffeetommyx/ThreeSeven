import assert from 'node:assert/strict';
import test from 'node:test';
import { RoomError, RoomStore } from '../server/src/room-store.js';

test('creates a host without exposing its token in the public lobby', () => {
  const store = new RoomStore();
  const { room, player } = store.create({
    clientId: 'client_host_123',
    name: '  Host   Player  '
  });

  assert.equal(player.seat, 1);
  assert.equal(player.isHost, true);
  assert.equal(player.name, 'Host Player');
  assert.ok(player.token.length >= 32);

  const publicLobby = store.publicLobby(room, player);
  assert.equal(publicLobby.you.seat, 1);
  assert.equal(publicLobby.seats[0].name, 'Host Player');
  assert.equal(JSON.stringify(publicLobby).includes(player.token), false);
  assert.equal(JSON.stringify(publicLobby).includes(player.clientId), false);
});

test('joins seats in order and refuses a fifth player', () => {
  const store = new RoomStore();
  const { room } = store.create({ clientId: 'client_number_1', name: 'One' });

  for (let number = 2; number <= 4; number += 1) {
    const { player } = store.join(room.code, {
      clientId: `client_number_${number}`,
      name: `Player ${number}`
    });
    assert.equal(player.seat, number);
  }

  assert.throws(
    () => store.join(room.code, { clientId: 'client_number_5', name: 'Five' }),
    error => error instanceof RoomError && error.code === 'ROOM_FULL'
  );
});

test('authenticates a room session with both client id and token', () => {
  const store = new RoomStore();
  const session = store.create({ clientId: 'client_auth_123', name: 'Host' });

  assert.equal(
    store.authenticate(session.room.code, session.player.clientId, session.player.token).player,
    session.player
  );
  assert.throws(
    () => store.authenticate(session.room.code, session.player.clientId, 'wrong-token'),
    error => error instanceof RoomError && error.code === 'INVALID_SESSION'
  );
});
