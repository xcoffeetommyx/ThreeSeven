import { randomBytes, timingSafeEqual } from 'node:crypto';
import { hydrateRoom } from './snapshot-store.js';

const ROOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const MAX_PLAYERS = 4;

export class RoomError extends Error {
  constructor(message, code, status = 400) {
    super(message);
    this.name = 'RoomError';
    this.code = code;
    this.status = status;
  }
}

export class RoomStore {
  constructor({
    randomBytesFn = randomBytes,
    now = Date.now,
    abandonedRoomTtlMs = 30 * 60 * 1000,
    completedRoomTtlMs = 15 * 60 * 1000,
    snapshotStore = null,
    restoredRooms = []
  } = {}) {
    this.rooms = new Map();
    this.randomBytes = randomBytesFn;
    this.now = now;
    this.abandonedRoomTtlMs = abandonedRoomTtlMs;
    this.completedRoomTtlMs = completedRoomTtlMs;
    this.snapshotStore = snapshotStore;

    for (const snapshot of restoredRooms) {
      const room = hydrateRoom(snapshot, this.now());
      if (this.#isExpired(room, this.now())) {
        this.snapshotStore?.delete(room.code);
        continue;
      }
      this.rooms.set(room.code, room);
    }
  }

  create({ clientId, name }) {
    const roomCode = this.#uniqueRoomCode();
    const createdAt = this.now();
    const room = {
      code: roomCode,
      phase: 'lobby',
      createdAt,
      lastActivityAt: createdAt,
      players: [],
      log: []
    };
    this.rooms.set(roomCode, room);
    const player = this.#addPlayer(room, { clientId, name, isHost: true });
    room.log.unshift(`${player.name} created the room.`);
    this.touch(room);
    return { room, player };
  }

  join(roomCode, { clientId, name }) {
    const room = this.get(roomCode);
    if (room.phase !== 'lobby') {
      throw new RoomError('This match has already started.', 'MATCH_STARTED', 409);
    }
    if (room.players.length >= MAX_PLAYERS) {
      throw new RoomError('This room is full.', 'ROOM_FULL', 409);
    }
    if (room.players.some(player => player.clientId === clientId)) {
      throw new RoomError(
        'This browser already has a seat. Reconnect with its private token.',
        'RECONNECT_REQUIRED',
        409
      );
    }

    const player = this.#addPlayer(room, { clientId, name, isHost: false });
    room.log.unshift(`${player.name} joined the room.`);
    this.touch(room);
    return { room, player };
  }

  get(roomCode) {
    const normalized = normalizeRoomCode(roomCode);
    let room = this.rooms.get(normalized);
    if (room && this.#isExpired(room, this.now())) {
      this.rooms.delete(normalized);
      this.snapshotStore?.delete(normalized);
      room = null;
    }
    if (!room) throw new RoomError('Room not found.', 'ROOM_NOT_FOUND', 404);
    return room;
  }

  authenticate(roomCode, clientId, token) {
    const room = this.get(roomCode);
    const player = room.players.find(candidate =>
      candidate.clientId === clientId && safeEqual(candidate.token, token)
    );
    if (!player) {
      throw new RoomError('Invalid room session.', 'INVALID_SESSION', 401);
    }
    return { room, player };
  }

  reconnect(roomCode, { clientId, token }) {
    const room = this.get(roomCode);
    const player = room.players.find(candidate =>
      candidate.clientId === clientId &&
      (safeEqual(candidate.token, token) || safeEqual(candidate.recoveryToken, token))
    );
    if (!player) {
      throw new RoomError('Invalid room session.', 'INVALID_SESSION', 401);
    }
    if (safeEqual(player.token, token)) player.recoveryToken = player.token;
    player.token = this.#newToken();
    this.touch(room);
    return { room, player };
  }

  confirmSession(player, token) {
    if (safeEqual(player.token, token)) player.recoveryToken = null;
  }

  removePlayer(room, player) {
    const index = room.players.indexOf(player);
    if (index === -1) return false;
    room.players.splice(index, 1);
    if (player.isHost && room.players.length) {
      room.players.sort((a, b) => a.seat - b.seat);
      room.players[0].isHost = true;
      room.log.unshift(`${room.players[0].name} is now the host.`);
    }
    room.log.unshift(`${player.name} left the room.`);
    this.touch(room);
    return true;
  }

  setReady(room, player, ready) {
    if (room.phase !== 'lobby') {
      throw new RoomError('Readiness is locked after the match starts.', 'MATCH_STARTED', 409);
    }
    player.ready = Boolean(ready);
    room.log.unshift(`${player.name} is ${player.ready ? 'ready' : 'not ready'}.`);
    this.touch(room);
  }

  setConnected(room, player, connected) {
    player.connected = Boolean(connected);
    player.disconnectedAt = player.connected ? null : this.now();
    this.touch(room);
  }

  touch(room) {
    room.lastActivityAt = this.now();
    this.snapshotStore?.save(room);
  }

  sweepExpired() {
    const now = this.now();
    const expired = [];
    for (const [code, room] of this.rooms) {
      if (!this.#isExpired(room, now)) continue;
      this.rooms.delete(code);
      this.snapshotStore?.delete(code);
      expired.push(code);
    }
    return expired;
  }

  publicLobby(room, viewer) {
    return {
      type: 'lobby',
      phase: room.phase,
      roomCode: room.code,
      you: {
        seat: viewer.seat,
        isHost: viewer.isHost,
        ready: viewer.ready
      },
      seats: room.players.map(player => ({
        seat: player.seat,
        name: player.name,
        ready: player.ready,
        connected: player.connected,
        host: player.isHost
      })),
      log: room.log.slice(0, 18)
    };
  }

  #addPlayer(room, { clientId, name, isHost }) {
    const occupiedSeats = new Set(room.players.map(player => player.seat));
    const seat = [1, 2, 3, 4].find(candidate => !occupiedSeats.has(candidate));
    if (!seat) throw new RoomError('This room is full.', 'ROOM_FULL', 409);
    const player = {
      seat,
      clientId,
      name: cleanPlayerName(name),
      isHost,
      ready: false,
      connected: false,
      disconnectedAt: null,
      token: this.#newToken(),
      recoveryToken: null,
      socket: null
    };
    room.players.push(player);
    return player;
  }

  #uniqueRoomCode() {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const bytes = this.randomBytes(5);
      let code = '';
      for (const byte of bytes) code += ROOM_ALPHABET[byte % ROOM_ALPHABET.length];
      if (!this.rooms.has(code)) return code;
    }
    throw new RoomError('Could not allocate a room code.', 'ROOM_CODE_EXHAUSTED', 503);
  }

  #newToken() {
    return this.randomBytes(32).toString('base64url');
  }

  #isExpired(room, now) {
    if (room.players.some(player => player.connected)) return false;
    const ttl = room.phase === 'complete'
      ? this.completedRoomTtlMs
      : this.abandonedRoomTtlMs;
    return now - room.lastActivityAt >= ttl;
  }
}

export function cleanClientId(value) {
  const clientId = String(value || '').trim();
  if (!/^[A-Za-z0-9_-]{8,128}$/.test(clientId)) {
    throw new RoomError('A valid client identifier is required.', 'INVALID_CLIENT_ID');
  }
  return clientId;
}

export function cleanPlayerName(value) {
  const name = String(value || '').trim().replace(/\s+/g, ' ').slice(0, 18);
  if (!name) throw new RoomError('A player name is required.', 'INVALID_PLAYER_NAME');
  return name;
}

export function normalizeRoomCode(value) {
  return String(value || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
}

function safeEqual(expected, supplied) {
  if (!expected || !supplied) return false;
  const left = Buffer.from(String(expected || ''));
  const right = Buffer.from(String(supplied || ''));
  return left.length === right.length && timingSafeEqual(left, right);
}
