import assert from 'node:assert/strict';
import test from 'node:test';
import { RoomStore } from '../server/src/room-store.js';
import { MatchEngine } from '../server/src/match-engine.js';
import { SnapshotStore } from '../server/src/snapshot-store.js';

test('persists a room snapshot and restores it into a fresh store', () => {
  const snapshotStore = new SnapshotStore();
  const store = new RoomStore({ snapshotStore });
  const host = store.create({ clientId: 'client_snap_host', name: 'Host' });
  store.setBotCount(host.room, host.player, 3);
  store.join(host.room.code, { clientId: 'client_snap_guest', name: 'Guest' });
  store.setConnected(host.room, host.player, true);

  const [snapshot] = snapshotStore.loadAll();
  assert.equal(snapshot.code, host.room.code);
  assert.equal(snapshot.players.length, 2);
  assert.equal(Object.hasOwn(snapshot.players[0], 'socket'), false);

  const restored = new RoomStore({ snapshotStore, restoredRooms: snapshotStore.loadAll() });
  const room = restored.get(host.room.code);
  assert.equal(room.players.length, 2);
  assert.equal(room.players[0].token, host.player.token);
  assert.equal(room.players[0].connected, false, 'no live socket survives a restart');
  assert.equal(room.players[0].isHost, true);
  assert.equal(room.botCount, 2);
  assert.equal(restored.playersForMatch(room).length, 4);
});

test('restores an in-progress match, including private hands', () => {
  const snapshotStore = new SnapshotStore();
  const store = new RoomStore({ snapshotStore });
  const matchEngine = new MatchEngine({ shuffleDeck: deck => deck.slice() });
  const host = store.create({ clientId: 'client_match_host', name: 'Host' });
  const guest = store.join(host.room.code, { clientId: 'client_match_guest', name: 'Guest' });

  const match = matchEngine.createMatch(host.room.players);
  host.room.match = match;
  host.room.phase = match.phase;
  store.touch(host.room);

  const leadId = host.room.match.players.find(player => player.seat === host.player.seat).hand[0].id;
  matchEngine.play(host.room.match, host.player.seat, [leadId]);
  store.touch(host.room);

  const restored = new RoomStore({ snapshotStore, restoredRooms: snapshotStore.loadAll() });
  const room = restored.get(host.room.code);
  assert.equal(room.phase, 'playing');
  assert.equal(room.match.activeSeat, guest.player.seat);
  assert.equal(room.match.currentLead.cards[0].id, leadId);
  assert.equal(room.match.players.find(player => player.seat === host.player.seat).hand.length, 6);
  assert.equal(room.match.drawPile.length, 38);
});

test('does not restore an expired room and drops it from the snapshot store', () => {
  let now = 1_000;
  const snapshotStore = new SnapshotStore();
  const store = new RoomStore({ snapshotStore, now: () => now, abandonedRoomTtlMs: 500 });
  const { room } = store.create({ clientId: 'client_expired_host', name: 'Host' });
  now += 600;

  const restored = new RoomStore({
    snapshotStore,
    now: () => now,
    abandonedRoomTtlMs: 500,
    restoredRooms: snapshotStore.loadAll()
  });
  assert.equal(restored.rooms.has(room.code), false);
  assert.deepEqual(snapshotStore.loadAll(), []);
});

test('deletes a room from the snapshot store once it expires from an active store', () => {
  let now = 1_000;
  const snapshotStore = new SnapshotStore();
  const store = new RoomStore({ snapshotStore, now: () => now, abandonedRoomTtlMs: 500 });
  const { room } = store.create({ clientId: 'client_sweep_host', name: 'Host' });
  now += 600;

  assert.deepEqual(store.sweepExpired(), [room.code]);
  assert.deepEqual(snapshotStore.loadAll(), []);
});
