import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS rooms (
    code TEXT PRIMARY KEY,
    data TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  )
`;

export class SnapshotStore {
  #db;
  #upsert;
  #remove;
  #selectAll;

  constructor({ file = ':memory:' } = {}) {
    if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
    this.#db = new DatabaseSync(file);
    this.#db.exec(SCHEMA);
    this.#upsert = this.#db.prepare(
      `INSERT INTO rooms (code, data, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(code) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`
    );
    this.#remove = this.#db.prepare('DELETE FROM rooms WHERE code = ?');
    this.#selectAll = this.#db.prepare('SELECT data FROM rooms');
  }

  save(room) {
    this.#upsert.run(room.code, JSON.stringify(serializeRoom(room)), Date.now());
  }

  delete(code) {
    this.#remove.run(code);
  }

  loadAll() {
    return this.#selectAll.all().map(row => JSON.parse(row.data));
  }

  close() {
    this.#db.close();
  }
}

function serializeRoom(room) {
  return {
    code: room.code,
    phase: room.phase,
    createdAt: room.createdAt,
    lastActivityAt: room.lastActivityAt,
    log: room.log,
    botCount: room.botCount || 0,
    players: room.players.map(serializePlayer),
    match: room.match || null
  };
}

function serializePlayer(player) {
  const { socket: _socket, ...rest } = player;
  return rest;
}

export function hydrateRoom(snapshot, now) {
  return {
    code: snapshot.code,
    phase: snapshot.phase,
    createdAt: snapshot.createdAt,
    lastActivityAt: snapshot.lastActivityAt,
    log: snapshot.log,
    botCount: snapshot.botCount || 0,
    players: snapshot.players.map(player => hydratePlayer(player, now)),
    match: snapshot.match || null
  };
}

function hydratePlayer(player, now) {
  return {
    ...player,
    socket: null,
    connected: false,
    disconnectedAt: player.connected ? now : player.disconnectedAt
  };
}
