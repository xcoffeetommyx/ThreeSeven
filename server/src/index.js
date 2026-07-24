import { fileURLToPath } from 'node:url';
import { createThirteenServer } from './app.js';
import { RoomStore } from './room-store.js';
import { SnapshotStore } from './snapshot-store.js';

const DEFAULT_DB_FILE = fileURLToPath(new URL('../../data/thirteen.sqlite3', import.meta.url));

const port = parsePort(process.env.PORT);
const host = process.env.HOST || '0.0.0.0';
const dbFile = process.env.DB_FILE || DEFAULT_DB_FILE;

const snapshotStore = new SnapshotStore({ file: dbFile });
const restoredRooms = snapshotStore.loadAll();
const roomStore = new RoomStore({ snapshotStore, restoredRooms });
console.log(`Restored ${roomStore.rooms.size} room(s) from ${dbFile}.`);

const server = createThirteenServer({ host, port, roomStore, snapshotStore });

try {
  const address = await server.listen();
  const shownHost = address.address === '0.0.0.0' ? '127.0.0.1' : address.address;
  console.log(`Thirteen companion server listening on http://${shownHost}:${address.port}`);
} catch (error) {
  console.error('Could not start Thirteen companion server.', error);
  process.exitCode = 1;
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, async () => {
    console.log(`Received ${signal}; closing Thirteen companion server.`);
    await server.close();
    process.exit(0);
  });
}

function parsePort(value) {
  if (value === undefined) return 4313;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('PORT must be an integer between 1 and 65535.');
  }
  return port;
}
