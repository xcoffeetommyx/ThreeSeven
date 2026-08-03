import assert from 'node:assert/strict';
import test from 'node:test';
import WebSocket from 'ws';
import { createThirteenServer } from '../server/src/app.js';
import { MatchEngine } from '../server/src/match-engine.js';
import rules from '../shared/rules.js';

const { getLegalMoves } = rules;

test('serves health, the game, and an authenticated lobby', async t => {
  const server = createThirteenServer({ host: '127.0.0.1', port: 0 });
  const address = await server.listen();
  const origin = `http://127.0.0.1:${address.port}`;
  t.after(() => server.close());

  const healthResponse = await fetch(`${origin}/health`);
  assert.equal(healthResponse.status, 200);
  assert.deepEqual(await healthResponse.json(), {
    ok: true,
    service: 'thirteen-server',
    version: 1
  });

  const gameResponse = await fetch(`${origin}/`);
  assert.equal(gameResponse.status, 200);
  const gameHtml = await gameResponse.text();
  assert.match(gameHtml, /<title>13 — Tiến Lên<\/title>/);
  assert.match(gameHtml, /src="\.\/shared\/rules\.js"/);

  const rulesResponse = await fetch(`${origin}/shared/rules.js`);
  assert.equal(rulesResponse.status, 200);
  assert.match(rulesResponse.headers.get('content-type'), /^text\/javascript/);
  assert.match(await rulesResponse.text(), /root\.ThirteenRules = rules/);

  const manifestResponse = await fetch(`${origin}/manifest.json`);
  assert.equal(manifestResponse.status, 200);
  assert.match(manifestResponse.headers.get('content-type'), /^application\/manifest\+json/);
  const manifest = await manifestResponse.json();
  assert.equal(manifest.display, 'standalone');
  assert.ok(manifest.icons.length >= 2);

  const swResponse = await fetch(`${origin}/sw.js`);
  assert.equal(swResponse.status, 200);
  assert.match(swResponse.headers.get('content-type'), /^text\/javascript/);
  assert.equal(swResponse.headers.get('service-worker-allowed'), '/');
  assert.match(await swResponse.text(), /addEventListener\('install'/);

  const faviconResponse = await fetch(`${origin}/favicon.ico`);
  assert.equal(faviconResponse.status, 200);
  assert.equal(faviconResponse.headers.get('content-type'), 'image/x-icon');

  const iconResponse = await fetch(`${origin}/icons/icon-512.png`);
  assert.equal(iconResponse.status, 200);
  assert.equal(iconResponse.headers.get('content-type'), 'image/png');

  const unknownIconResponse = await fetch(`${origin}/icons/nonexistent.png`);
  assert.equal(unknownIconResponse.status, 404);

  const hostSession = await postJson(`${origin}/api/rooms`, {
    clientId: 'client_host_test',
    name: 'Host'
  });
  const guestSession = await postJson(
    `${origin}/api/rooms/${hostSession.roomCode}/join`,
    {
      clientId: 'client_guest_test',
      name: 'Guest'
    }
  );

  assert.equal(hostSession.isHost, true);
  assert.equal(hostSession.seat, 1);
  assert.equal(guestSession.isHost, false);
  assert.equal(guestSession.seat, 2);
  assert.notEqual(hostSession.token, guestSession.token);

  const socketUrl = origin.replace('http:', 'ws:') +
    `/api/rooms/${hostSession.roomCode}/ws` +
    `?clientId=client_host_test&token=${encodeURIComponent(hostSession.token)}`;
  const socket = new WebSocket(socketUrl);
  t.after(() => socket.close());

  const messages = [];
  socket.on('message', raw => messages.push(JSON.parse(raw.toString())));
  await new Promise((resolve, reject) => {
    socket.once('open', resolve);
    socket.once('error', reject);
  });
  await waitFor(() => messages.some(message => message.type === 'lobby'));

  const welcome = messages.find(message => message.type === 'welcome');
  const lobby = messages.find(message => message.type === 'lobby');
  assert.equal(welcome.seat, 1);
  assert.equal(lobby.seats.length, 2);
  assert.equal(lobby.you.isHost, true);
  assert.equal(JSON.stringify(lobby).includes(hostSession.token), false);
  assert.equal(JSON.stringify(lobby).includes(guestSession.token), false);

  socket.send(JSON.stringify({ type: 'set_ready', ready: true }));
  await waitFor(() =>
    messages.some(message => message.type === 'lobby' && message.you.ready === true)
  );

  const replacementSession = await postJson(
    `${origin}/api/rooms/${hostSession.roomCode}/reconnect`,
    {
      clientId: 'client_host_test',
      token: hostSession.token
    }
  );
  const replaced = new Promise(resolve => {
    socket.once('close', (code, reason) => resolve({ code, reason: reason.toString() }));
  });
  const replacement = await openSocket(
    origin,
    replacementSession,
    'client_host_test'
  );
  t.after(() => replacement.socket.close());
  assert.deepEqual(await replaced, {
    code: 4001,
    reason: 'Replaced by a newer connection'
  });
  await waitFor(() => replacement.messages.some(message => message.type === 'lobby'));
  assert.equal(latest(replacement.messages, 'lobby').you.seat, 1);

  const voluntarilyClosed = new Promise(resolve => {
    replacement.socket.once('close', (code, reason) => {
      resolve({ code, reason: reason.toString() });
    });
  });
  replacement.socket.send(JSON.stringify({ type: 'leave_room' }));
  assert.deepEqual(await voluntarilyClosed, { code: 1000, reason: 'Left room' });
  const remainingPlayers = server.roomStore.get(hostSession.roomCode).players;
  assert.equal(remainingPlayers.length, 1);
  assert.equal(remainingPlayers[0].seat, 2);
  assert.equal(remainingPlayers[0].isHost, true);
});

test('starts an authoritative private match and accepts validated plays', async t => {
  const matchEngine = new MatchEngine({ shuffleDeck: deck => deck.slice() });
  const server = createThirteenServer({
    host: '127.0.0.1',
    port: 0,
    matchEngine
  });
  const address = await server.listen();
  const origin = `http://127.0.0.1:${address.port}`;
  t.after(() => server.close());

  const hostSession = await postJson(`${origin}/api/rooms`, {
    clientId: 'match_host_client',
    name: 'Host'
  });
  const guestSession = await postJson(
    `${origin}/api/rooms/${hostSession.roomCode}/join`,
    {
      clientId: 'match_guest_client',
      name: 'Guest'
    }
  );

  const host = await openSocket(origin, hostSession, 'match_host_client');
  const guest = await openSocket(origin, guestSession, 'match_guest_client');
  t.after(() => host.socket.close());
  t.after(() => guest.socket.close());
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
  await waitFor(() =>
    host.messages.some(message => message.type === 'match_state') &&
    guest.messages.some(message => message.type === 'match_state')
  );

  const hostStart = latest(host.messages, 'match_state');
  const guestStart = latest(guest.messages, 'match_state');
  assert.equal(hostStart.state.activeSeat, 1);
  assert.deepEqual(hostStart.hand.map(card => card.suit), Array(13).fill('S'));
  assert.deepEqual(guestStart.hand.map(card => card.suit), Array(13).fill('C'));
  assert.deepEqual(
    hostStart.state.players.map(player => player.type),
    ['human', 'human', 'bot', 'bot']
  );
  assert.ok(hostStart.state.players.every(player => !Object.hasOwn(player, 'hand')));
  assert.equal(JSON.stringify(hostStart).includes('"3C"'), false);
  assert.equal(JSON.stringify(guestStart).includes('"4S"'), false);
  assert.equal(JSON.stringify(hostStart).includes(guestSession.token), false);
  assert.equal(JSON.stringify(guestStart).includes(hostSession.token), false);

  const hostMatchMessageCount = host.messages.filter(message => message.type === 'match_state').length;
  const guestMatchMessageCount = guest.messages.filter(message => message.type === 'match_state').length;
  host.socket.send(JSON.stringify({ type: 'play', cardIds: ['3S'] }));
  await waitFor(() =>
    host.messages.filter(message => message.type === 'match_state').length >
      hostMatchMessageCount &&
    guest.messages.filter(message => message.type === 'match_state').length >
      guestMatchMessageCount
  );

  const hostAfterPlay = latest(host.messages, 'match_state');
  const guestAfterPlay = latest(guest.messages, 'match_state');
  assert.equal(hostAfterPlay.hand.length, 12);
  assert.equal(hostAfterPlay.state.activeSeat, 2);
  assert.equal(hostAfterPlay.state.currentLead.cards[0].id, '3S');
  assert.equal(guestAfterPlay.hand.length, 13);
  assert.equal(JSON.stringify(guestAfterPlay).includes('"4S"'), false);

  const hostBeforeDisconnect = host.messages.filter(message => message.type === 'match_state').length;
  const guestHandBeforeRefresh = guestAfterPlay.hand.map(card => card.id);
  const guestClosed = new Promise(resolve => guest.socket.once('close', resolve));
  guest.socket.close();
  await guestClosed;
  await waitFor(() =>
    host.messages.filter(message => message.type === 'match_state').length >
      hostBeforeDisconnect &&
    latest(host.messages, 'match_state').state.players
      .find(player => player.seat === 2).connected === false
  );

  const recoveredSession = await postJson(
    `${origin}/api/rooms/${hostSession.roomCode}/reconnect`,
    {
      clientId: 'match_guest_client',
      token: guestSession.token
    }
  );
  assert.equal(recoveredSession.seat, 2);
  assert.notEqual(recoveredSession.token, guestSession.token);

  const recoveredGuest = await openSocket(
    origin,
    recoveredSession,
    'match_guest_client'
  );
  t.after(() => recoveredGuest.socket.close());
  await waitFor(() =>
    recoveredGuest.messages.some(message => message.type === 'match_state')
  );
  const recoveredView = latest(recoveredGuest.messages, 'match_state');
  assert.deepEqual(recoveredView.hand.map(card => card.id), guestHandBeforeRefresh);
  assert.equal(recoveredView.state.activeSeat, 2);
  assert.equal(recoveredView.state.currentLead.cards[0].id, '3S');

  const staleResponse = await fetch(
    `${origin}/api/rooms/${hostSession.roomCode}/reconnect`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        clientId: 'match_guest_client',
        token: guestSession.token
      })
    }
  );
  assert.equal(staleResponse.status, 401);
  assert.equal((await staleResponse.json()).code, 'INVALID_SESSION');
});

test('starts the next round on host request, carrying scores forward', async t => {
  const matchEngine = new MatchEngine({ shuffleDeck: deck => deck.slice() });
  const server = createThirteenServer({ host: '127.0.0.1', port: 0, matchEngine });
  const address = await server.listen();
  const origin = `http://127.0.0.1:${address.port}`;
  t.after(() => server.close());

  const hostSession = await postJson(`${origin}/api/rooms`, {
    clientId: 'next_round_host', name: 'Host'
  });
  const guestSession = await postJson(
    `${origin}/api/rooms/${hostSession.roomCode}/join`,
    { clientId: 'next_round_guest', name: 'Guest' }
  );

  const host = await openSocket(origin, hostSession, 'next_round_host');
  const guest = await openSocket(origin, guestSession, 'next_round_guest');
  t.after(() => host.socket.close());
  t.after(() => guest.socket.close());
  await waitFor(() =>
    host.messages.some(m => m.type === 'lobby') && guest.messages.some(m => m.type === 'lobby')
  );

  host.socket.send(JSON.stringify({ type: 'set_ready', ready: true }));
  guest.socket.send(JSON.stringify({ type: 'set_ready', ready: true }));
  await waitFor(() =>
    latest(host.messages, 'lobby')?.you.ready === true &&
    latest(guest.messages, 'lobby')?.you.ready === true
  );
  host.socket.send(JSON.stringify({ type: 'start_match' }));
  await waitFor(() => host.messages.some(m => m.type === 'match_state'));

  // Refusing a next round while the round is still live.
  const errorsBefore = host.messages.filter(m => m.type === 'error').length;
  host.socket.send(JSON.stringify({ type: 'next_round' }));
  await waitFor(() => host.messages.filter(m => m.type === 'error').length > errorsBefore);
  assert.equal(latest(host.messages, 'error').code, 'ROUND_IN_PROGRESS');

  // Drive the round to completion through the authoritative server.
  const room = server.roomStore.get(hostSession.roomCode);
  await waitFor(() => {
    if (room.match.roundOver) return true;
    const active = room.match.players.find(p => p.seat === room.match.activeSeat);
    const socket = active.seat === 1 ? host.socket : guest.socket;
    const moves = getLegalMoves(
      active.hand,
      room.match.currentLead && room.match.currentLead.combo,
      room.match.openingRequired
    );
    if (moves.length) socket.send(JSON.stringify({ type: 'play', cardIds: moves[0].cards.map(c => c.id) }));
    else socket.send(JSON.stringify({ type: 'pass' }));
    return false;
  }, 8_000);

  const finished = latest(host.messages, 'match_state').state;
  assert.equal(finished.roundOver, true);
  const scoresAfterRoundOne = new Map(finished.players.map(p => [p.seat, p.score]));
  assert.ok([...scoresAfterRoundOne.values()].some(score => score !== 0));
  const roundOne = finished.round;

  // A non-host cannot start the next round.
  const guestErrors = guest.messages.filter(m => m.type === 'error').length;
  guest.socket.send(JSON.stringify({ type: 'next_round' }));
  await waitFor(() => guest.messages.filter(m => m.type === 'error').length > guestErrors);
  assert.equal(latest(guest.messages, 'error').code, 'HOST_REQUIRED');

  // The host can, and every seat keeps its running total.
  host.socket.send(JSON.stringify({ type: 'next_round' }));
  await waitFor(() => latest(host.messages, 'match_state').state.roundOver === false);

  const nextRound = latest(host.messages, 'match_state');
  assert.equal(nextRound.state.roundOver, false);
  assert.equal(nextRound.hand.length, 13, 'a fresh hand is dealt');
  assert.deepEqual(nextRound.state.placements, []);
  assert.notEqual(nextRound.state.round, roundOne);
  for (const player of nextRound.state.players) {
    assert.equal(player.score, scoresAfterRoundOne.get(player.seat), `seat ${player.seat} kept its score`);
  }
  // The other player is dealt into the same new round.
  await waitFor(() => latest(guest.messages, 'match_state').state.roundOver === false);
  assert.equal(latest(guest.messages, 'match_state').hand.length, 13);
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
