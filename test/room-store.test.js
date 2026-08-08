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

test('host configures zero to three CPU seats and joining humans reduce capacity', () => {
  const store = new RoomStore();
  const host = store.create({ clientId: 'client_cpu_host', name: 'Host' });

  store.setBotCount(host.room, host.player, 3);
  let lobby = store.publicLobby(host.room, host.player);
  assert.equal(lobby.botCount, 3);
  assert.equal(lobby.maxBotCount, 3);
  assert.deepEqual(lobby.seats.map(seat => seat.bot || false), [false, true, true, true]);
  assert.ok(lobby.seats.slice(1).every(seat => seat.ready && seat.connected));
  assert.deepEqual(
    store.playersForMatch(host.room).map(player => player.type),
    ['human', 'bot', 'bot', 'bot']
  );

  const guest = store.join(host.room.code, { clientId: 'client_cpu_guest', name: 'Guest' });
  lobby = store.publicLobby(host.room, host.player);
  assert.equal(lobby.botCount, 2);
  assert.equal(lobby.maxBotCount, 2);
  assert.deepEqual(lobby.seats.map(seat => seat.bot || false), [false, false, true, true]);
  assert.throws(
    () => store.setBotCount(host.room, guest.player, 1),
    error => error instanceof RoomError && error.code === 'HOST_REQUIRED'
  );
  assert.throws(
    () => store.setBotCount(host.room, host.player, 3),
    error => error instanceof RoomError && error.code === 'INVALID_BOT_COUNT'
  );

  store.setBotCount(host.room, host.player, 0);
  assert.equal(store.publicLobby(host.room, host.player).botCount, 0);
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

test('rotates the private token while preserving the same room seat', () => {
  const store = new RoomStore();
  const session = store.create({ clientId: 'client_reconnect_123', name: 'Host' });
  const originalToken = session.player.token;

  const recovered = store.reconnect(session.room.code, {
    clientId: session.player.clientId,
    token: originalToken
  });

  assert.equal(recovered.player, session.player);
  assert.equal(recovered.player.seat, 1);
  assert.notEqual(recovered.player.token, originalToken);
  assert.throws(
    () => store.authenticate(session.room.code, session.player.clientId, originalToken),
    error => error instanceof RoomError && error.code === 'INVALID_SESSION'
  );
  const firstRotatedToken = recovered.player.token;
  const retried = store.reconnect(session.room.code, {
    clientId: session.player.clientId,
    token: originalToken
  });
  assert.notEqual(retried.player.token, firstRotatedToken);
  store.confirmSession(retried.player, retried.player.token);
  assert.throws(
    () => store.reconnect(session.room.code, {
      clientId: session.player.clientId,
      token: originalToken
    }),
    error => error instanceof RoomError && error.code === 'INVALID_SESSION'
  );
  assert.equal(
    store.authenticate(
      session.room.code,
      session.player.clientId,
      retried.player.token
    ).player,
    session.player
  );
});

test('expires only fully disconnected rooms after their lifecycle grace period', () => {
  let now = 1_000;
  const store = new RoomStore({
    now: () => now,
    abandonedRoomTtlMs: 500,
    completedRoomTtlMs: 100
  });
  const active = store.create({ clientId: 'client_active_123', name: 'Active' });
  const abandoned = store.create({ clientId: 'client_abandon_123', name: 'Abandoned' });

  store.setConnected(active.room, active.player, true);
  now += 600;

  assert.deepEqual(store.sweepExpired(), [abandoned.room.code]);
  assert.equal(store.get(active.room.code), active.room);

  store.setConnected(active.room, active.player, false);
  active.room.phase = 'complete';
  now += 99;
  assert.deepEqual(store.sweepExpired(), []);
  now += 1;
  assert.deepEqual(store.sweepExpired(), [active.room.code]);
  assert.throws(
    () => store.get(active.room.code),
    error => error instanceof RoomError && error.code === 'ROOM_NOT_FOUND'
  );
});

test('voluntary lobby departure frees the seat and promotes a remaining host', () => {
  const store = new RoomStore();
  const host = store.create({ clientId: 'client_leave_host', name: 'Host' });
  const second = store.join(host.room.code, {
    clientId: 'client_leave_second',
    name: 'Second'
  });
  const third = store.join(host.room.code, {
    clientId: 'client_leave_third',
    name: 'Third'
  });

  assert.equal(store.removePlayer(host.room, second.player), true);
  const replacement = store.join(host.room.code, {
    clientId: 'client_leave_new',
    name: 'Replacement'
  });
  assert.equal(replacement.player.seat, 2);

  assert.equal(store.removePlayer(host.room, host.player), true);
  assert.equal(replacement.player.isHost, true);
  assert.equal(third.player.isHost, false);
});
