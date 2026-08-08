import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';
import { createThreeSevenServer } from '../server/src/app.js';
import { MatchEngine } from '../server/src/match-engine.js';
import { RoomStore } from '../server/src/room-store.js';
import { SnapshotStore } from '../server/src/snapshot-store.js';

test('an in-progress match survives a graceful restart against the same database file', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'three-seven-restart-'));
  const dbFile = join(dir, 'three-seven.sqlite3');
  let secondServer = null;
  let recoveredSocket = null;
  t.after(async () => {
    recoveredSocket?.close();
    await secondServer?.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  const firstSnapshotStore = new SnapshotStore({ file: dbFile });
  const firstRoomStore = new RoomStore({ snapshotStore: firstSnapshotStore });
  const matchEngine = new MatchEngine({ shuffleDeck: deck => deck.slice() });
  const firstServer = createThreeSevenServer({
    host: '127.0.0.1',
    port: 0,
    roomStore: firstRoomStore,
    snapshotStore: firstSnapshotStore,
    matchEngine,
    botTurnDelayMs: 0
  });
  const firstAddress = await firstServer.listen();
  const firstOrigin = `http://127.0.0.1:${firstAddress.port}`;

  const hostSession = await postJson(`${firstOrigin}/api/rooms`, {
    clientId: 'restart_host_client',
    name: 'Host'
  });
  const guestSession = await postJson(
    `${firstOrigin}/api/rooms/${hostSession.roomCode}/join`,
    { clientId: 'restart_guest_client', name: 'Guest' }
  );

  const host = await openSocket(firstOrigin, hostSession, 'restart_host_client');
  const guest = await openSocket(firstOrigin, guestSession, 'restart_guest_client');
  await waitFor(() =>
    host.messages.some(message => message.type === 'lobby') &&
    guest.messages.some(message => message.type === 'lobby')
  );

  host.socket.send(JSON.stringify({ type: 'set_ready', ready: true }));
  guest.socket.send(JSON.stringify({ type: 'set_ready', ready: true }));
  await waitFor(() =>
    latest(host.messages, 'lobby')?.you.ready === true &&
    latest(guest.messages, 'lobby')?.you.ready === true
  );

  host.socket.send(JSON.stringify({ type: 'start_match' }));
  await waitFor(() => host.messages.some(message => message.type === 'match_state'));

  const leadId = latest(host.messages, 'match_state').hand[0].id;
  host.socket.send(JSON.stringify({ type: 'play', cardIds: [leadId] }));
  await waitFor(() =>
    latest(host.messages, 'match_state')?.state.currentLead?.cards[0].id === leadId
  );
  const guestHandBeforeRestart = latest(guest.messages, 'match_state').hand.map(card => card.id);

  await firstServer.close();

  const secondSnapshotStore = new SnapshotStore({ file: dbFile });
  const restoredRooms = secondSnapshotStore.loadAll();
  const secondRoomStore = new RoomStore({ snapshotStore: secondSnapshotStore, restoredRooms });
  secondServer = createThreeSevenServer({
    host: '127.0.0.1',
    port: 0,
    roomStore: secondRoomStore,
    snapshotStore: secondSnapshotStore,
    matchEngine,
    botTurnDelayMs: 0
  });
  const secondAddress = await secondServer.listen();
  const secondOrigin = `http://127.0.0.1:${secondAddress.port}`;

  const restoredRoom = secondRoomStore.get(hostSession.roomCode);
  assert.equal(restoredRoom.phase, 'playing');
  assert.equal(restoredRoom.match.currentLead.cards[0].id, leadId);
  assert.equal(restoredRoom.match.drawPile.length, 38);
  assert.ok(restoredRoom.players.every(player => player.connected === false));

  const recoveredGuestSession = await postJson(
    `${secondOrigin}/api/rooms/${hostSession.roomCode}/reconnect`,
    { clientId: 'restart_guest_client', token: guestSession.token }
  );
  const recoveredGuest = await openSocket(secondOrigin, recoveredGuestSession, 'restart_guest_client');
  recoveredSocket = recoveredGuest.socket;
  await waitFor(() => recoveredGuest.messages.some(message => message.type === 'match_state'));

  const recoveredView = latest(recoveredGuest.messages, 'match_state');
  assert.deepEqual(recoveredView.hand.map(card => card.id), guestHandBeforeRestart);
  assert.equal(recoveredView.state.activeSeat, recoveredGuestSession.seat);
  assert.equal(recoveredView.state.currentLead.cards[0].id, leadId);
  assert.equal(recoveredView.state.drawCount, 38);
});

async function postJson(url, body) {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body)
  });
  const payload = await response.json();
  assert.equal(response.ok, true, payload.error);
  return payload;
}

async function openSocket(origin, session, clientId) {
  const socketUrl = origin.replace('http:', 'ws:') +
    `/api/rooms/${session.roomCode}/ws` +
    `?clientId=${encodeURIComponent(clientId)}&token=${encodeURIComponent(session.token)}`;
  const socket = new WebSocket(socketUrl);
  const messages = [];
  socket.on('message', raw => messages.push(JSON.parse(raw.toString())));
  await new Promise((resolve, reject) => {
    socket.once('open', resolve);
    socket.once('error', reject);
  });
  return { socket, messages };
}

function latest(messages, type) {
  return messages.findLast(message => message.type === type);
}

async function waitFor(predicate, timeoutMs = 1_000) {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('Timed out waiting for condition.');
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}
