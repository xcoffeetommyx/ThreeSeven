import assert from 'node:assert/strict';
import test from 'node:test';
import WebSocket from 'ws';
import { createThirteenServer } from '../server/src/app.js';
import { MatchEngine } from '../server/src/match-engine.js';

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
