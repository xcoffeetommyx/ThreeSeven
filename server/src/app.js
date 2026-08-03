import { createReadStream } from 'node:fs';
import { access } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, WebSocket } from 'ws';
import { MatchEngine } from './match-engine.js';
import { RoomError, RoomStore, cleanClientId, cleanPlayerName } from './room-store.js';

const DEFAULT_GAME_FILE = fileURLToPath(new URL('../../Thirteen.html', import.meta.url));
const DEFAULT_RULES_FILE = fileURLToPath(new URL('../../shared/rules.js', import.meta.url));
const DEFAULT_MANIFEST_FILE = fileURLToPath(new URL('../../manifest.json', import.meta.url));
const DEFAULT_SERVICE_WORKER_FILE = fileURLToPath(new URL('../../sw.js', import.meta.url));
const DEFAULT_FAVICON_FILE = fileURLToPath(new URL('../../favicon.ico', import.meta.url));
const DEFAULT_ICONS_DIR = fileURLToPath(new URL('../../icons/', import.meta.url));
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

export function createThirteenServer({
  host = '0.0.0.0',
  port = 4313,
  gameFile = DEFAULT_GAME_FILE,
  rulesFile = DEFAULT_RULES_FILE,
  manifestFile = DEFAULT_MANIFEST_FILE,
  serviceWorkerFile = DEFAULT_SERVICE_WORKER_FILE,
  faviconFile = DEFAULT_FAVICON_FILE,
  iconsDir = DEFAULT_ICONS_DIR,
  roomStore = new RoomStore(),
  matchEngine = new MatchEngine(),
  snapshotStore = null,
  cleanupIntervalMs = 60 * 1000
} = {}) {
  const sockets = new WebSocketServer({ noServer: true, maxPayload: MAX_BODY_BYTES });
  const cleanupTimer = cleanupIntervalMs > 0
    ? setInterval(() => roomStore.sweepExpired(), cleanupIntervalMs)
    : null;
  cleanupTimer?.unref();
  const http = createHttpServer((request, response) => {
    handleHttp(request, response, {
      gameFile,
      rulesFile,
      manifestFile,
      serviceWorkerFile,
      faviconFile,
      iconsDir,
      roomStore
    }).catch(error => {
      sendError(response, error);
    });
  });

  http.on('upgrade', (request, socket, head) => {
    try {
      const url = new URL(request.url, 'http://thirteen.local');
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
    } else {
      broadcastLobby(roomStore, room);
    }

    socket.on('message', raw => {
      try {
        const message = JSON.parse(raw.toString());
        handleSocketMessage({ message, socket, room, player, roomStore, matchEngine });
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
        access(manifestFile),
        access(serviceWorkerFile),
        access(faviconFile)
      ]);
      await new Promise((resolve, reject) => {
        http.once('error', reject);
        http.listen(port, host, resolve);
      });
      return http.address();
    },
    async close() {
      if (cleanupTimer) clearInterval(cleanupTimer);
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
  manifestFile,
  serviceWorkerFile,
  faviconFile,
  iconsDir,
  roomStore
}) {
  const url = new URL(request.url, 'http://thirteen.local');

  if (request.method === 'GET' && url.pathname === '/health') {
    return sendJson(response, 200, {
      ok: true,
      service: 'thirteen-server',
      version: 1
    });
  }

  if (request.method === 'GET' && (url.pathname === '/' || url.pathname === '/Thirteen.html')) {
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

function handleSocketMessage({ message, socket, room, player, roomStore, matchEngine }) {
  if (!message || typeof message.type !== 'string') {
    throw new RoomError('A message type is required.', 'INVALID_MESSAGE');
  }

  if (message.type === 'leave_room') {
    player.socket = null;
    roomStore.removePlayer(room, player);
    if (room.match && !room.match.roundOver) {
      matchEngine.replaceWithBot(room.match, player.seat);
      matchEngine.runBots(room.match);
      room.phase = room.match.phase;
      roomStore.touch(room);
      broadcastMatch(matchEngine, room);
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

  if (message.type === 'start_match') {
    if (room.phase !== 'lobby' || room.match) {
      throw new RoomError('This match has already started.', 'MATCH_STARTED', 409);
    }
    if (!player.isHost) {
      throw new RoomError('Only the host can start the match.', 'HOST_REQUIRED', 403);
    }
    if (room.players.length < 2) {
      throw new RoomError('At least two players are required.', 'PLAYERS_REQUIRED', 409);
    }
    if (!room.players.every(candidate => candidate.connected && candidate.ready)) {
      throw new RoomError('Every player must be connected and ready.', 'PLAYERS_NOT_READY', 409);
    }
    const match = matchEngine.createMatch(room.players);
    matchEngine.runBots(match);
    room.match = match;
    room.phase = match.phase;
    roomStore.touch(room);
    broadcastMatch(matchEngine, room);
    return;
  }

  if (message.type === 'next_round') {
    if (!room.match || !room.match.roundOver) {
      throw new RoomError('The current round is still in progress.', 'ROUND_IN_PROGRESS', 409);
    }
    if (!player.isHost) {
      throw new RoomError('Only the host can start the next round.', 'HOST_REQUIRED', 403);
    }
    if (room.players.length < 2) {
      throw new RoomError('At least two players are required.', 'PLAYERS_REQUIRED', 409);
    }
    if (!room.players.every(candidate => candidate.connected)) {
      throw new RoomError('Every player must be connected.', 'PLAYERS_NOT_READY', 409);
    }
    // Seats keep their running totals across rounds; a seat vacated mid-series
    // is refilled by a bot that inherits that seat's score, so the table's
    // points stay consistent from round to round.
    const carryScores = new Map(room.match.players.map(entry => [entry.seat, entry.score]));
    const match = matchEngine.createMatch(room.players, {
      carryScores,
      round: (room.match.round || 1) + 1
    });
    matchEngine.runBots(match);
    room.match = match;
    room.phase = match.phase;
    roomStore.touch(room);
    broadcastMatch(matchEngine, room);
    return;
  }

  if (message.type === 'play') {
    matchEngine.play(room.match, player.seat, message.cardIds);
    matchEngine.runBots(room.match);
    room.phase = room.match.phase;
    roomStore.touch(room);
    broadcastMatch(matchEngine, room);
    return;
  }

  if (message.type === 'pass') {
    matchEngine.pass(room.match, player.seat);
    matchEngine.runBots(room.match);
    room.phase = room.match.phase;
    roomStore.touch(room);
    broadcastMatch(matchEngine, room);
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
