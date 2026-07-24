import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import rules from '../shared/rules.js';

const htmlUrl = new URL('../Thirteen.html', import.meta.url);

test('browser entry point loads the shared rules and starts Solo', async () => {
  const browser = await loadBrowserGame();

  assert.match(browser.app.innerHTML, /Quick Round/);
  assert.ok(browser.actions.has('start'));

  browser.actions.get('start').onclick({});

  assert.match(browser.app.innerHTML, /class="screen game-screen"/);
  assert.match(browser.app.innerHTML, /13 · Solo/);
});

test('browser entry point still reaches Hot Seat setup and starts a round', async () => {
  const browser = await loadBrowserGame();

  browser.actions.get('hotseatSetup').onclick({});
  assert.match(browser.app.innerHTML, /<h1 class="screen-title">Hot Seat<\/h1>/);
  assert.ok(browser.actions.has('startHotseat'));

  browser.actions.get('startHotseat').onclick({});
  assert.match(browser.app.innerHTML, /(?:handoff-screen|screen game-screen)/);
});

test('browser entry point uses its companion-server origin automatically', async () => {
  const browser = await loadBrowserGame({
    protocol: 'https:',
    origin: 'https://thirteen.example.ts.net'
  });

  browser.actions.get('friendsMenu').onclick({});

  assert.match(browser.app.innerHTML, /Live rooms ready/);
  assert.match(
    browser.app.innerHTML,
    /value="https:\/\/thirteen\.example\.ts\.net"/
  );
});

test('browser entry point restores a persisted room with a rotated token', async () => {
  const serverUrl = 'https://thirteen.example.ts.net';
  const clientId = 'client_restore_123';
  const oldToken = 'old-private-token';
  const sockets = [];
  const requests = [];

  class FakeWebSocket {
    static OPEN = 1;

    constructor(url) {
      this.url = url;
      this.readyState = 0;
      sockets.push(this);
    }

    close() {}
  }

  const browser = await loadBrowserGame(
    { protocol: 'https:', origin: serverUrl },
    {
      initialStorage: {
        'thirteen.multiplayer.client.v1': clientId,
        'thirteen.multiplayer.session.v1': JSON.stringify({
          serverUrl,
          roomCode: 'K7P4Q',
          clientId,
          token: oldToken,
          playerName: 'Returning Player',
          isHost: false
        })
      },
      WebSocketImpl: FakeWebSocket,
      fetchImpl: async (url, options) => {
        requests.push({ url, options });
        return {
          ok: true,
          status: 200,
          async json() {
            return {
              ok: true,
              roomCode: 'K7P4Q',
              seat: 2,
              isHost: false,
              token: 'rotated-private-token'
            };
          }
        };
      }
    }
  );

  await waitFor(() => sockets.length === 1);

  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, `${serverUrl}/api/rooms/K7P4Q/reconnect`);
  assert.deepEqual(JSON.parse(requests[0].options.body), {
    clientId,
    token: oldToken
  });
  assert.match(sockets[0].url, /token=rotated-private-token/);
  assert.equal(
    JSON.parse(browser.storage.get('thirteen.multiplayer.session.v1')).token,
    'rotated-private-token'
  );
  assert.match(browser.app.innerHTML, /Room Lobby/);
});

async function loadBrowserGame(
  browserLocation = { protocol: 'file:', origin: 'null' },
  {
    initialStorage = {},
    fetchImpl,
    WebSocketImpl
  } = {}
) {
  const html = await readFile(htmlUrl, 'utf8');
  assert.match(html, /<script src="\.\/shared\/rules\.js"><\/script>/);

  const inlineScripts = [...html.matchAll(/<script>\s*([\s\S]*?)<\/script>/g)];
  assert.equal(inlineScripts.length, 1);

  const actions = new Map();
  const app = {
    innerHTML: '',
    insertAdjacentHTML() {},
    querySelector() {
      return null;
    },
    querySelectorAll(selector) {
      if (selector !== '[data-action]') return [];
      actions.clear();
      for (const match of this.innerHTML.matchAll(/<button[^>]*data-action="([^"]+)"[^>]*>/g)) {
        const button = {
          dataset: { action: match[1] },
          onclick: null
        };
        actions.set(match[1], button);
      }
      return [...actions.values()];
    }
  };
  const toast = {
    textContent: '',
    classList: {
      add() {},
      remove() {}
    }
  };
  const storage = new Map(Object.entries(initialStorage));
  const globals = {
    ThirteenRules: rules,
    document: {
      getElementById(id) {
        if (id === 'app') return app;
        if (id === 'toast') return toast;
        return null;
      },
      addEventListener() {}
    },
    window: {
      addEventListener() {}
    },
    localStorage: {
      getItem(key) {
        return storage.has(key) ? storage.get(key) : null;
      },
      setItem(key, value) {
        storage.set(key, String(value));
      },
      removeItem(key) {
        storage.delete(key);
      }
    },
    navigator: {},
    location: browserLocation,
    setTimeout() {
      return 1;
    },
    clearTimeout() {},
    console
  };
  if (fetchImpl) globals.fetch = fetchImpl;
  if (WebSocketImpl) globals.WebSocket = WebSocketImpl;
  const context = vm.createContext(globals);

  new vm.Script(inlineScripts[0][1], { filename: 'Thirteen.html' }).runInContext(context);
  return { app, actions, storage };
}

async function waitFor(predicate, timeoutMs = 1_000) {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('Timed out waiting for condition.');
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}
