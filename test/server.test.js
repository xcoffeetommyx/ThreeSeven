import assert from 'node:assert/strict';
import test from 'node:test';
import WebSocket from 'ws';
import { createThreeSevenServer } from '../server/src/app.js';
import { MatchEngine } from '../server/src/match-engine.js';
import rules from '../shared/rules.js';

const { getLegalMoves } = rules;

test('serves the branded PWA shell, health endpoint, and shared rules', async t => {
  const server = createThreeSevenServer({ host: '127.0.0.1', port: 0, botTurnDelayMs: 0 });
  const address = await server.listen();
  const origin = `http://127.0.0.1:${address.port}`;
  t.after(() => server.close());

  const health = await fetch(`${origin}/health`);
  assert.deepEqual(await health.json(), { ok: true, service: 'three-seven-server', version: 1 });

  const html = await (await fetch(`${origin}/`)).text();
  assert.match(html, /<title>3s & 7s<\/title>/);
  assert.match(html, /src="\.\/shared\/rules\.js"/);
  assert.match(html, /src="\.\/shared\/card-presentation\.js"/);

  const sharedRules = await (await fetch(`${origin}/shared/rules.js`)).text();
  assert.match(sharedRules, /root\.ThreeSevenRules = rules/);
  const sharedPresentation = await (await fetch(`${origin}/shared/card-presentation.js`)).text();
  assert.match(sharedPresentation, /root\.CardcadePresentation = presentation/);

  const manifest = await (await fetch(`${origin}/manifest.json`)).json();
  assert.equal(manifest.name, '3s & 7s');
  assert.equal(manifest.display, 'standalone');
  assert.equal((await fetch(`${origin}/sw.js`)).status, 200);
  assert.equal((await fetch(`${origin}/icons/icon-512.png`)).status, 200);
  const pixelFont = await fetch(`${origin}/assets/fonts/pixelify-sans-latin.woff2`);
  assert.equal(pixelFont.status, 200);
  assert.equal(pixelFont.headers.get('content-type'), 'font/woff2');
  const cardRankFont = await fetch(`${origin}/assets/fonts/cardcade-pixel-ranks.woff2`);
  assert.equal(cardRankFont.status, 200);
  assert.equal(cardRankFont.headers.get('content-type'), 'font/woff2');
  assert.ok((await pixelFont.arrayBuffer()).byteLength > 10_000);
});

test('runs an authenticated two-player match without leaking private hands', async t => {
  const matchEngine = new MatchEngine({ shuffleDeck: deck => deck.slice() });
  const server = createThreeSevenServer({
    host: '127.0.0.1', port: 0, matchEngine, botTurnDelayMs: 0
  });
  const address = await server.listen();
  const origin = `http://127.0.0.1:${address.port}`;
  t.after(() => server.close());

  const hostSession = await postJson(`${origin}/api/rooms`, {
    clientId: 'match_host_client', name: 'Host'
  });
  const guestSession = await postJson(`${origin}/api/rooms/${hostSession.roomCode}/join`, {
    clientId: 'match_guest_client', name: 'Guest'
  });
  const host = await openSocket(origin, hostSession, 'match_host_client');
  const guest = await openSocket(origin, guestSession, 'match_guest_client');
  t.after(() => host.socket.close());
  t.after(() => guest.socket.close());

  await waitFor(() => latest(host.messages, 'lobby') && latest(guest.messages, 'lobby'));
  host.socket.send(JSON.stringify({ type: 'set_ready', ready: true }));
  guest.socket.send(JSON.stringify({ type: 'set_ready', ready: true }));
  await waitFor(() => latest(host.messages, 'lobby')?.you.ready && latest(guest.messages, 'lobby')?.you.ready);
  host.socket.send(JSON.stringify({ type: 'start_match' }));
  await waitFor(() => latest(host.messages, 'match_state') && latest(guest.messages, 'match_state'));

  const hostStart = latest(host.messages, 'match_state');
  const guestStart = latest(guest.messages, 'match_state');
  assert.equal(hostStart.hand.length, 7);
  assert.equal(guestStart.hand.length, 7);
  assert.equal(hostStart.state.drawCount, 38);
  assert.equal(hostStart.state.players.length, 2);
  assert.deepEqual(hostStart.state.players.map(player => player.type), ['human', 'human']);
  assert.equal(hostStart.state.openingCardId, '7S');
  assert.equal(hostStart.state.activeSeat, 1);
  assert.equal(hostStart.state.dealerSeat, 2);
  assert.equal(hostStart.state.openingRequired, false);
  assert.ok(hostStart.state.players.every(player => !Object.hasOwn(player, 'hand')));

  const guestUnplayedCard = guestStart.hand.find(card => card.id !== '7S').id;
  assert.equal(JSON.stringify(hostStart).includes(`"${guestUnplayedCard}"`), false);

  const leadId = hostStart.hand[0].id;
  host.socket.send(JSON.stringify({ type: 'play', cardIds: [leadId] }));
  await waitFor(() => latest(host.messages, 'match_state')?.state.currentLead?.cards[0].id === leadId);
  assert.equal(latest(host.messages, 'match_state').hand.length, 6);
  assert.equal(latest(guest.messages, 'match_state').state.activeSeat, 2);

  guest.socket.send(JSON.stringify({ type: 'pass' }));
  await waitFor(() => latest(host.messages, 'match_state')?.state.drawCount === 37);
  const guestAfterPass = latest(guest.messages, 'match_state');
  assert.equal(guestAfterPass.hand.length, 8);
  const drawnCard = guestAfterPass.hand.find(card => !guestStart.hand.some(start => start.id === card.id));
  assert.ok(drawnCard);
  assert.equal(JSON.stringify(latest(host.messages, 'match_state')).includes(`"${drawnCard.id}"`), false);

  guest.socket.close();
  await waitFor(() => latest(host.messages, 'match_state')?.state.players.find(player => player.seat === 2)?.connected === false);
  const recoveredSession = await postJson(
    `${origin}/api/rooms/${hostSession.roomCode}/reconnect`,
    { clientId: 'match_guest_client', token: guestSession.token }
  );
  const recovered = await openSocket(origin, recoveredSession, 'match_guest_client');
  t.after(() => recovered.socket.close());
  await waitFor(() => latest(recovered.messages, 'match_state'));
  assert.deepEqual(
    latest(recovered.messages, 'match_state').hand.map(card => card.id),
    guestAfterPass.hand.map(card => card.id)
  );
});

test('host can fill a private room with three CPUs and start after readying', async t => {
  const matchEngine = new MatchEngine({ shuffleDeck: deck => deck.slice() });
  const server = createThreeSevenServer({
    host: '127.0.0.1', port: 0, matchEngine, botTurnDelayMs: 50
  });
  const address = await server.listen();
  const origin = `http://127.0.0.1:${address.port}`;
  t.after(() => server.close());

  const hostSession = await postJson(`${origin}/api/rooms`, {
    clientId: 'cpu_host_client', name: 'Host'
  });
  const host = await openSocket(origin, hostSession, 'cpu_host_client');
  t.after(() => host.socket.close());
  await waitFor(() => latest(host.messages, 'lobby'));

  host.socket.send(JSON.stringify({ type: 'set_bot_count', count: 3 }));
  await waitFor(() => latest(host.messages, 'lobby')?.botCount === 3);
  const lobby = latest(host.messages, 'lobby');
  assert.equal(lobby.seats.filter(seat => seat.bot).length, 3);
  assert.ok(lobby.seats.filter(seat => seat.bot).every(seat => seat.ready));

  host.socket.send(JSON.stringify({ type: 'set_ready', ready: true }));
  await waitFor(() => latest(host.messages, 'lobby')?.you.ready === true);
  host.socket.send(JSON.stringify({ type: 'start_match' }));
  await waitFor(() => latest(host.messages, 'match_state'));

  const started = latest(host.messages, 'match_state');
  assert.equal(started.hand.length, 7);
  assert.equal(started.state.players.length, 4);
  assert.deepEqual(started.state.players.map(player => player.type), ['human', 'bot', 'bot', 'bot']);
  assert.equal(started.state.drawCount, 24);
});

test('host advances a completed series round with scores and placements preserved', async t => {
  const matchEngine = new MatchEngine({ shuffleDeck: deck => deck.slice() });
  const server = createThreeSevenServer({
    host: '127.0.0.1', port: 0, matchEngine, botTurnDelayMs: 0
  });
  const address = await server.listen();
  const origin = `http://127.0.0.1:${address.port}`;
  t.after(() => server.close());

  const hostSession = await postJson(`${origin}/api/rooms`, { clientId: 'round_host_1', name: 'Host' });
  const guestSession = await postJson(`${origin}/api/rooms/${hostSession.roomCode}/join`, {
    clientId: 'round_guest_1', name: 'Guest'
  });
  const host = await openSocket(origin, hostSession, 'round_host_1');
  const guest = await openSocket(origin, guestSession, 'round_guest_1');
  t.after(() => host.socket.close());
  t.after(() => guest.socket.close());
  await waitFor(() => latest(host.messages, 'lobby') && latest(guest.messages, 'lobby'));
  host.socket.send(JSON.stringify({ type: 'set_ready', ready: true }));
  guest.socket.send(JSON.stringify({ type: 'set_ready', ready: true }));
  await waitFor(() => latest(host.messages, 'lobby')?.you.ready && latest(guest.messages, 'lobby')?.you.ready);
  host.socket.send(JSON.stringify({ type: 'start_match' }));
  await waitFor(() => latest(host.messages, 'match_state'));

  const room = server.roomStore.get(hostSession.roomCode);
  playRoundToEnd(matchEngine, room.match);
  room.phase = room.match.phase;
  server.roomStore.touch(room);
  const carried = new Map(room.match.players.map(player => [player.seat, player.score]));

  host.socket.send(JSON.stringify({ type: 'next_round' }));
  await waitFor(() => latest(host.messages, 'match_state')?.state.round === 2);
  const roundTwo = latest(host.messages, 'match_state');
  assert.equal(roundTwo.hand.length, 7);
  assert.equal(roundTwo.state.drawCount, 38);
  assert.equal(roundTwo.state.openingCardId, '7H');
  assert.equal(roundTwo.state.activeSeat, 2);
  assert.equal(roundTwo.state.dealerSeat, 1);
  assert.equal(roundTwo.state.openingRequired, false);
  assert.deepEqual(roundTwo.state.placements, []);
  for (const player of roundTwo.state.players) {
    assert.equal(player.score, carried.get(player.seat));
    assert.equal(player.placementHistory.length, 1);
  }
});

test('online double-or-nothing choice is restricted to the guaranteed leader and carries into Round 4', async t => {
  const matchEngine = new MatchEngine({ shuffleDeck: deck => deck.slice() });
  const server = createThreeSevenServer({
    host: '127.0.0.1', port: 0, matchEngine, botTurnDelayMs: 0
  });
  const address = await server.listen();
  const origin = `http://127.0.0.1:${address.port}`;
  t.after(() => server.close());

  const hostSession = await postJson(`${origin}/api/rooms`, {
    clientId: 'mercy_host_1', name: 'Leader'
  });
  const guestSession = await postJson(`${origin}/api/rooms/${hostSession.roomCode}/join`, {
    clientId: 'mercy_guest_1', name: 'Guest'
  });
  const host = await openSocket(origin, hostSession, 'mercy_host_1');
  const guest = await openSocket(origin, guestSession, 'mercy_guest_1');
  t.after(() => host.socket.close());
  t.after(() => guest.socket.close());
  await waitFor(() => latest(host.messages, 'lobby') && latest(guest.messages, 'lobby'));
  host.socket.send(JSON.stringify({ type: 'set_ready', ready: true }));
  guest.socket.send(JSON.stringify({ type: 'set_ready', ready: true }));
  await waitFor(() => latest(host.messages, 'lobby')?.you.ready && latest(guest.messages, 'lobby')?.you.ready);
  host.socket.send(JSON.stringify({ type: 'start_match', doubleOrNothing: true }));
  await waitFor(() => latest(host.messages, 'match_state'));
  assert.equal(latest(host.messages, 'match_state').state.doubleOrNothingEnabled, true);

  const room = server.roomStore.get(hostSession.roomCode);
  room.match = matchEngine.createMatch(
    room.players.map(player => ({ ...player, type: 'human' })),
    {
      round: 3,
      carryScores: new Map([[1, 20], [2, 0]]),
      carryPlacements: new Map([[1, [1, 1]], [2, [2, 2]]]),
      doubleOrNothingEnabled: true
    }
  );
  playRoundToEnd(matchEngine, room.match);
  room.phase = room.match.phase;
  server.roomStore.touch(room);
  assert.equal(room.match.mercyOfferPending, true);

  guest.socket.send(JSON.stringify({ type: 'mercy_choice', accept: true }));
  await waitFor(() => latest(guest.messages, 'error')?.code === 'MERCY_LEADER_REQUIRED');
  host.socket.send(JSON.stringify({ type: 'mercy_choice', accept: true }));
  await waitFor(() => latest(host.messages, 'match_state')?.state.doubleOrNothing?.leaderSeat === 1);
  const accepted = latest(host.messages, 'match_state').state;
  assert.equal(accepted.mercyOfferPending, false);
  assert.ok(accepted.doubleOrNothing.amount > 0);

  host.socket.send(JSON.stringify({ type: 'next_round' }));
  await waitFor(() => latest(host.messages, 'match_state')?.state.round === 4);
  assert.deepEqual(latest(host.messages, 'match_state').state.doubleOrNothing, accepted.doubleOrNothing);
});

function playRoundToEnd(engine, match) {
  let actions = 0;
  while (!match.roundOver && actions < 2_000) {
    const player = match.players.find(candidate => candidate.seat === match.activeSeat);
    const moves = getLegalMoves(
      player.hand,
      match.currentLead && match.currentLead.combo,
      match.openingRequired ? match.openingCardId : null,
      match.round
    );
    if (moves.length) engine.play(match, player.seat, moves[0].cards.map(card => card.id));
    else engine.pass(match, player.seat);
    actions += 1;
  }
  assert.ok(actions < 2_000);
}

async function postJson(url, body) {
  const response = await fetch(url, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body)
  });
  const payload = await response.json();
  assert.equal(response.ok, true, payload.error);
  return payload;
}

async function openSocket(origin, session, clientId) {
  const socketUrl = origin.replace('http:', 'ws:') +
    `/api/rooms/${session.roomCode}/ws?clientId=${encodeURIComponent(clientId)}&token=${encodeURIComponent(session.token)}`;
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

async function waitFor(predicate, timeoutMs = 2_000) {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('Timed out waiting for condition.');
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}
