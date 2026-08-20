import { createReadStream } from 'node:fs';
import { access } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, WebSocket } from 'ws';
import { MatchEngine } from './match-engine.js';
import { RoomError, RoomStore, cleanClientId, cleanPlayerName } from './room-store.js';

const DEFAULT_GAME_FILE = fileURLToPath(new URL('../../ThreeSeven.html', import.meta.url));
const DEFAULT_RULES_FILE = fileURLToPath(new URL('../../shared/rules.js', import.meta.url));
const DEFAULT_PRESENTATION_FILE = fileURLToPath(new URL('../../shared/card-presentation.js', import.meta.url));
const DEFAULT_MANIFEST_FILE = fileURLToPath(new URL('../../manifest.json', import.meta.url));
const DEFAULT_SERVICE_WORKER_FILE = fileURLToPath(new URL('../../sw.js', import.meta.url));
const DEFAULT_FAVICON_FILE = fileURLToPath(new URL('../../favicon.ico', import.meta.url));
const DEFAULT_ICONS_DIR = fileURLToPath(new URL('../../icons/', import.meta.url));
const DEFAULT_PIXEL_FONT_FILE = fileURLToPath(new URL('../../assets/fonts/pixelify-sans-latin.woff2', import.meta.url));
const DEFAULT_CARD_RANK_FONT_FILE = fileURLToPath(new URL('../../assets/fonts/cardcade-pixel-ranks.woff2', import.meta.url));
const ICON_FILES = new Set([
  'icon-192.png',
  'icon-512.png',
  'icon-maskable-192.png',
  'icon-maskable-512.png',
  'apple-touch-icon.png',
  'favicon-16.png',
  'favicon-32.png'
]);
const MAX_BODY_BYTES = 16 * 1024;

export function createThreeSevenServer({
  host = '0.0.0.0',
  port = 4313,
  gameFile = DEFAULT_GAME_FILE,
  rulesFile = DEFAULT_RULES_FILE,
  presentationFile = DEFAULT_PRESENTATION_FILE,
  manifestFile = DEFAULT_MANIFEST_FILE,
  serviceWorkerFile = DEFAULT_SERVICE_WORKER_FILE,
  faviconFile = DEFAULT_FAVICON_FILE,
  iconsDir = DEFAULT_ICONS_DIR,
  pixelFontFile = DEFAULT_PIXEL_FONT_FILE,
  cardRankFontFile = DEFAULT_CARD_RANK_FONT_FILE,
  roomStore = new RoomStore(),
  matchEngine = new MatchEngine(),
  snapshotStore = null,
  cleanupIntervalMs = 60 * 1000,
  // How long a bot pauses before taking its turn. Bots are driven one turn at
  // a time with a broadcast each, so this is also how long the previous
  // player's move stays on the table before the next one lands. Zero in tests,
  // where the wait is only dead time.
  botTurnDelayMs = 850
} = {}) {
  const sockets = new WebSocketServer({ noServer: true, maxPayload: MAX_BODY_BYTES });
  // Keyed by room code rather than held on the room, so a pending timer can
  // never end up in a persisted room snapshot.
  const botTimers = new Map();

  function clearBotTimer(code) {
    const timer = botTimers.get(code);
    if (!timer) return;
    clearTimeout(timer);
    botTimers.delete(code);
  }

  // Takes the next bot turn -- one turn only -- then broadcasts and queues the
  // one after it. Resolving a whole chain of bot turns before broadcasting
  // collapses them into a single state update, so players saw only the last
  // move of the chain and the ones before it appeared never to have happened.
  function scheduleBotTurns(room) {
    clearBotTimer(room.code);
    if (!room.match || room.match.roundOver) return;
    const active = room.match.players.find(entry => entry.seat === room.match.activeSeat);
    if (!active || active.type !== 'bot') return;

    const timer = setTimeout(() => {
      botTimers.delete(room.code);
      // The room may have been swept, left, or replaced by a new round while
      // this was queued.
      if (roomStore.rooms.get(room.code) !== room) return;
      let played = false;
      try {
        played = matchEngine.runBotTurn(room.match);
      } catch (_) {
        return; // never spin on a bot that cannot move
      }
      if (!played) return;
      room.phase = room.match.phase;
      roomStore.touch(room);
      broadcastMatch(matchEngine, room);
      scheduleBotTurns(room);
    }, botTurnDelayMs);
    timer.unref?.();
    botTimers.set(room.code, timer);
  }
  const cleanupTimer = cleanupIntervalMs > 0
    ? setInterval(() => roomStore.sweepExpired(), cleanupIntervalMs)
    : null;
  cleanupTimer?.unref();
  const http = createHttpServer((request, response) => {
    handleHttp(request, response, {
      gameFile,
      rulesFile,
      presentationFile,
      manifestFile,
      serviceWorkerFile,
      faviconFile,
      iconsDir,
      pixelFontFile,
      cardRankFontFile,
      roomStore
    }).catch(error => {
      sendError(response, error);
    });
  });

  http.on('upgrade', (request, socket, head) => {
    try {
      const url = new URL(request.url, 'http://threeseven.local');
      const match = url.pathname.match(/^\/api\/rooms\/([A-Za-z0-9]+)\/ws$/);
      if (!match) return rejectUpgrade(socket, 404, 'Not Found');

      const clientId = cleanClientId(url.searchParams.get('clientId'));
      const token = url.searchParams.get('token') || '';
      const session = roomStore.authenticate(match[1], clientId, token);
      sockets.handleUpgrade(request, socket, head, websocket => {
        roomStore.confirmSession(session.player, token);
        sockets.emit('connection', websocket, request, session);
      });
    } catch (error) {
      const status = error instanceof RoomError ? error.status : 500;
      rejectUpgrade(socket, status, status === 401 ? 'Unauthorized' : 'Bad Request');
    }
  });

  sockets.on('connection', (socket, _request, { room, player }) => {
    if (player.socket && player.socket.readyState === WebSocket.OPEN) {
      player.socket.close(4001, 'Replaced by a newer connection');
    }
    player.socket = socket;
    roomStore.setConnected(room, player, true);

    sendSocket(socket, {
      type: 'welcome',
      roomCode: room.code,
      seat: player.seat,
      isHost: player.isHost
    });
    if (room.phase === 'playing' || room.phase === 'complete') {
      broadcastMatch(matchEngine, room);
      // Picks the bots back up if a bot was on turn and nothing is pending --
      // after a server restart restored the room, say. Guarded so a client
      // reconnecting repeatedly cannot keep pushing the next turn back.
      if (!botTimers.has(room.code)) scheduleBotTurns(room);
    } else {
      broadcastLobby(roomStore, room);
    }

    socket.on('message', raw => {
      try {
        const message = JSON.parse(raw.toString());
        handleSocketMessage({ message, socket, room, player, roomStore, matchEngine, scheduleBotTurns });
      } catch (error) {
        const normalized = normalizeError(error);
        sendSocket(socket, {
          type: 'error',
          error: normalized.message,
          code: normalized.code
        });
      }
    });

    socket.on('close', () => {
      if (player.socket !== socket) return;
      player.socket = null;
      room.log.unshift(`${player.name} disconnected.`);
      roomStore.setConnected(room, player, false);
      if (room.match) broadcastMatch(matchEngine, room);
      else broadcastLobby(roomStore, room);
    });
  });

  return {
    host,
    port,
    roomStore,
    matchEngine,
    http,
    async listen() {
      await Promise.all([
        access(gameFile),
        access(rulesFile),
        access(presentationFile),
        access(manifestFile),
        access(serviceWorkerFile),
        access(faviconFile),
        access(pixelFontFile),
        access(cardRankFontFile)
      ]);
      await new Promise((resolve, reject) => {
        http.once('error', reject);
        http.listen(port, host, resolve);
      });
      return http.address();
    },
    async close() {
      if (cleanupTimer) clearInterval(cleanupTimer);
      for (const timer of botTimers.values()) clearTimeout(timer);
      botTimers.clear();
      for (const room of roomStore.rooms.values()) {
        for (const player of room.players) {
          if (!player.socket) continue;
          player.socket = null;
          roomStore.setConnected(room, player, false);
        }
      }
      for (const client of sockets.clients) client.close(1001, 'Server shutting down');
      await new Promise(resolve => sockets.close(resolve));
      if (http.listening) {
        await new Promise((resolve, reject) => {
          http.close(error => error ? reject(error) : resolve());
        });
      }
      snapshotStore?.close();
    }
  };
}

async function handleHttp(request, response, {
  gameFile,
  rulesFile,
  presentationFile,
  manifestFile,
  serviceWorkerFile,
  faviconFile,
  iconsDir,
  pixelFontFile,
  cardRankFontFile,
  roomStore
}) {
  const url = new URL(request.url, 'http://threeseven.local');

  if (request.method === 'GET' && url.pathname === '/health') {
    return sendJson(response, 200, {
      ok: true,
      service: 'three-seven-server',
      version: 1
    });
  }

  if (request.method === 'GET' && (url.pathname === '/' || url.pathname === '/ThreeSeven.html')) {
    response.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-cache'
    });
    createReadStream(gameFile).pipe(response);
    return;
  }

  if (request.method === 'GET' && url.pathname === '/shared/rules.js') {
    response.writeHead(200, {
      'content-type': 'text/javascript; charset=utf-8',
      'cache-control': 'no-cache'
    });
    createReadStream(rulesFile).pipe(response);
    return;
  }

  if (request.method === 'GET' && url.pathname === '/shared/card-presentation.js') {
    response.writeHead(200, {
      'content-type': 'text/javascript; charset=utf-8',
      'cache-control': 'no-cache'
    });
    createReadStream(presentationFile).pipe(response);
    return;
  }

  if (request.method === 'GET' && url.pathname === '/manifest.json') {
    response.writeHead(200, {
      'content-type': 'application/manifest+json; charset=utf-8',
      'cache-control': 'no-cache'
    });
    createReadStream(manifestFile).pipe(response);
    return;
  }

  if (request.method === 'GET' && url.pathname === '/sw.js') {
    response.writeHead(200, {
      'content-type': 'text/javascript; charset=utf-8',
      'cache-control': 'no-cache',
      'service-worker-allowed': '/'
    });
    createReadStream(serviceWorkerFile).pipe(response);
    return;
  }

  if (request.method === 'GET' && url.pathname === '/favicon.ico') {
    response.writeHead(200, {
      'content-type': 'image/x-icon',
      'cache-control': 'public, max-age=86400'
    });
    createReadStream(faviconFile).pipe(response);
    return;
  }

  if (request.method === 'GET' && url.pathname === '/assets/fonts/pixelify-sans-latin.woff2') {
    response.writeHead(200, {
      'content-type': 'font/woff2',
      'cache-control': 'public, max-age=31536000, immutable'
    });
    createReadStream(pixelFontFile).pipe(response);
    return;
  }

  if (request.method === 'GET' && url.pathname === '/assets/fonts/cardcade-pixel-ranks.woff2') {
    response.writeHead(200, {
      'content-type': 'font/woff2',
      'cache-control': 'public, max-age=31536000, immutable'
    });
    createReadStream(cardRankFontFile).pipe(response);
    return;
  }

  const iconMatch = url.pathname.match(/^\/icons\/([A-Za-z0-9_-]+\.png)$/);
  if (request.method === 'GET' && iconMatch && ICON_FILES.has(iconMatch[1])) {
    response.writeHead(200, {
      'content-type': 'image/png',
      'cache-control': 'public, max-age=86400'
    });
    createReadStream(join(iconsDir, iconMatch[1])).pipe(response);
    return;
  }

  if (request.method === 'POST' && url.pathname === '/api/rooms') {
    const body = await readJson(request);
    const session = roomStore.create({
      clientId: cleanClientId(body.clientId),
      name: cleanPlayerName(body.name)
    });
    return sendJson(response, 201, sessionResponse(session));
  }

  const joinMatch = url.pathname.match(/^\/api\/rooms\/([A-Za-z0-9]+)\/join$/);
  if (request.method === 'POST' && joinMatch) {
    const body = await readJson(request);
    const session = roomStore.join(joinMatch[1], {
      clientId: cleanClientId(body.clientId),
      name: cleanPlayerName(body.name)
    });
    return sendJson(response, 200, sessionResponse(session));
  }

  const reconnectMatch = url.pathname.match(/^\/api\/rooms\/([A-Za-z0-9]+)\/reconnect$/);
  if (request.method === 'POST' && reconnectMatch) {
    const body = await readJson(request);
    const session = roomStore.reconnect(reconnectMatch[1], {
      clientId: cleanClientId(body.clientId),
      token: String(body.token || '')
    });
    return sendJson(response, 200, sessionResponse(session));
  }

  throw new RoomError('Route not found.', 'NOT_FOUND', 404);
}

function handleSocketMessage({ message, socket, room, player, roomStore, matchEngine, scheduleBotTurns }) {
  if (!message || typeof message.type !== 'string') {
    throw new RoomError('A message type is required.', 'INVALID_MESSAGE');
  }

  if (message.type === 'leave_room') {
    player.socket = null;
    roomStore.removePlayer(room, player);
    if (room.match) {
      if (!room.match.matchOver) matchEngine.replaceWithBot(room.match, player.seat);
      room.phase = room.match.phase;
      roomStore.touch(room);
      broadcastMatch(matchEngine, room);
      scheduleBotTurns(room);
    } else {
      broadcastLobby(roomStore, room);
    }
    socket.close(1000, 'Left room');
    return;
  }

  if (message.type === 'set_ready') {
    roomStore.setReady(room, player, message.ready);
    broadcastLobby(roomStore, room);
    return;
  }

  if (message.type === 'set_bot_count') {
    roomStore.setBotCount(room, player, message.count);
    broadcastLobby(roomStore, room);
    return;
  }

  if (message.type === 'start_match') {
    if (room.phase !== 'lobby' || room.match) {
      throw new RoomError('This match has already started.', 'MATCH_STARTED', 409);
    }
    if (!player.isHost) {
      throw new RoomError('Only the host can start the match.', 'HOST_REQUIRED', 403);
    }
    const matchPlayers = roomStore.playersForMatch(room);
    if (matchPlayers.length < 2) {
      throw new RoomError('At least two players are required.', 'PLAYERS_REQUIRED', 409);
    }
    if (!room.players.every(candidate => candidate.connected && candidate.ready)) {
      throw new RoomError('Every player must be connected and ready.', 'PLAYERS_NOT_READY', 409);
    }
    const match = matchEngine.createMatch(matchPlayers, {
      doubleOrNothingEnabled: message.doubleOrNothing === true
    });
    room.match = match;
    room.phase = match.phase;
    roomStore.touch(room);
    broadcastMatch(matchEngine, room);
    scheduleBotTurns(room);
    return;
  }

  if (message.type === 'next_round') {
    if (!room.match || !room.match.roundOver) {
      throw new RoomError('The current round is still in progress.', 'ROUND_IN_PROGRESS', 409);
    }
    if (!player.isHost) {
      throw new RoomError('Only the host can start the next round.', 'HOST_REQUIRED', 403);
    }
    if (room.match.matchOver || room.match.round >= 4) {
      throw new RoomError('This four-round match is complete.', 'MATCH_COMPLETE', 409);
    }
    if (room.match.mercyOfferPending) {
      throw new RoomError('The guaranteed leader must choose before Round 4.', 'MERCY_DECISION_REQUIRED', 409);
    }
    if (room.match.players.length < 2) {
      throw new RoomError('At least two players are required.', 'PLAYERS_REQUIRED', 409);
    }
    if (!room.players.every(candidate => candidate.connected)) {
      throw new RoomError('Every player must be connected.', 'PLAYERS_NOT_READY', 409);
    }
    // Seats keep their running totals across rounds; a seat vacated mid-series
    // is refilled by a bot that inherits that seat's score, so the table's
    // points stay consistent from round to round.
    const carryScores = new Map(room.match.players.map(entry => [entry.seat, entry.score]));
    const carryPlacements = new Map(
      room.match.players.map(entry => [entry.seat, entry.placementHistory])
    );
    const roundPlayers = room.players.map(entry => ({ ...entry, type: 'human' }));
    for (const previous of room.match.players) {
      if (previous.type !== 'bot' || roundPlayers.some(entry => entry.seat === previous.seat)) continue;
      roundPlayers.push({
        seat: previous.seat,
        name: previous.name,
        type: 'bot',
        style: previous.style
      });
    }
    const match = matchEngine.createMatch(roundPlayers, {
      carryScores,
      carryPlacements,
      round: (room.match.round || 1) + 1,
      doubleOrNothingEnabled: room.match.doubleOrNothingEnabled === true,
      doubleOrNothingWager: room.match.doubleOrNothing
    });
    room.match = match;
    room.phase = match.phase;
    roomStore.touch(room);
    broadcastMatch(matchEngine, room);
    scheduleBotTurns(room);
    return;
  }

  if (message.type === 'mercy_choice') {
    matchEngine.resolveMercyOffer(room.match, player.seat, message.accept === true);
    room.phase = room.match.phase;
    roomStore.touch(room);
    broadcastMatch(matchEngine, room);
    return;
  }

  if (message.type === 'play') {
    matchEngine.play(room.match, player.seat, message.cardIds);
    room.phase = room.match.phase;
    roomStore.touch(room);
    // Broadcast this move on its own before any bot answers it, so the player
    // who made it actually sees it land.
    broadcastMatch(matchEngine, room);
    scheduleBotTurns(room);
    return;
  }

  if (message.type === 'pass') {
    matchEngine.pass(room.match, player.seat);
    room.phase = room.match.phase;
    roomStore.touch(room);
    broadcastMatch(matchEngine, room);
    scheduleBotTurns(room);
    return;
  }

  throw new RoomError('Unknown message type.', 'UNKNOWN_MESSAGE');
}

function broadcastLobby(roomStore, room) {
  for (const player of room.players) {
    if (!player.socket || player.socket.readyState !== WebSocket.OPEN) continue;
    sendSocket(player.socket, roomStore.publicLobby(room, player));
  }
}

function broadcastMatch(matchEngine, room) {
  if (!room.match) return;
  const connections = new Map(
    room.players.map(player => [player.seat, player.connected])
  );
  for (const player of room.players) {
    if (!player.socket || player.socket.readyState !== WebSocket.OPEN) continue;
    sendSocket(player.socket, matchEngine.viewFor(room.match, player.seat, connections));
  }
}

function sessionResponse({ room, player }) {
  return {
    ok: true,
    roomCode: room.code,
    seat: player.seat,
    isHost: player.isHost,
    token: player.token
  };
}

async function readJson(request) {
  const chunks = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    if (length > MAX_BODY_BYTES) {
      throw new RoomError('Request body is too large.', 'BODY_TOO_LARGE', 413);
    }
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new RoomError('Request body must be valid JSON.', 'INVALID_JSON');
  }
}

function sendJson(response, status, payload) {
  const body = JSON.stringify(payload);
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store'
  });
  response.end(body);
}

function sendError(response, error) {
  const normalized = normalizeError(error);
  if (response.headersSent) {
    response.destroy();
    return;
  }
  sendJson(response, normalized.status, {
    ok: false,
    error: normalized.message,
    code: normalized.code
  });
}

function normalizeError(error) {
  if (error instanceof RoomError) return error;
  console.error(error);
  return new RoomError('Internal server error.', 'INTERNAL_ERROR', 500);
}

function sendSocket(socket, payload) {
  socket.send(JSON.stringify(payload));
}

function rejectUpgrade(socket, status, reason) {
  socket.write(`HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\n\r\n`);
  socket.destroy();
}
