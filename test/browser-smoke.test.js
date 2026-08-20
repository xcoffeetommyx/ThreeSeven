import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import presentation from '../shared/card-presentation.js';
import rules from '../shared/rules.js';

const htmlUrl = new URL('../ThreeSeven.html', import.meta.url);

test('browser entry point loads the shared rules and starts Solo', async () => {
  const browser = await loadBrowserGame();

  assert.match(browser.app.innerHTML, /Solo Match/);
  assert.match(browser.app.innerHTML, /home-screen/);
  assert.match(browser.app.innerHTML, /hero-action/);
  assert.match(browser.app.innerHTML, /<svg class="ui-icon/);
  assert.ok(browser.actions.has('start'));

  browser.actions.get('start').onclick({});

  assert.match(browser.app.innerHTML, /class="screen game-screen"/);
  assert.match(browser.app.innerHTML, /3s & 7s · Solo/);
  assert.match(browser.app.innerHTML, /data-round="1"/);
  assert.match(browser.app.innerHTML, /class="suit-hierarchy"/);
  assert.match(browser.app.innerHTML, /7 (?:opens|in stock)/);
  assert.match(browser.app.innerHTML, /7 cards/);
  assert.match(browser.app.innerHTML, /Stock 24/);
  assert.match(browser.app.innerHTML, /class="action-btn play"/);
});

test('touch selection toggles the same card cleanly and keeps multi-select uniform', async () => {
  let browser;
  for (let attempt = 0; attempt < 12; attempt += 1) {
    browser = await loadBrowserGame();
    browser.actions.get('start').onclick({});
    if (browser.cards.some(card => card.selectable)) break;
  }
  assert.ok(browser.cards.some(card => card.selectable), 'a human opening turn should be available for the interaction test');

  const firstCard = browser.cards.find(card => card.selectable);
  const firstId = firstCard.dataset.card;
  firstCard.onclick({});
  assert.equal(selectedCardIds(browser.app.innerHTML).includes(firstId), true);
  assert.doesNotMatch(browser.app.innerHTML, /class="[^"]*card[^"]*selected[^"]*focused/);

  const second = browser.cards.find(card => card.dataset.card !== firstId);
  const secondId = second.dataset.card;
  second.onclick({});
  assert.deepEqual(new Set(selectedCardIds(browser.app.innerHTML)), new Set([firstId, secondId]));
  assert.doesNotMatch(browser.app.innerHTML, /class="[^"]*card[^"]*selected[^"]*focused/);

  browser.cards.find(card => card.dataset.card === firstId).onclick({});
  assert.deepEqual(selectedCardIds(browser.app.innerHTML), [secondId]);

  browser.cards.find(card => card.dataset.card === secondId).onclick({});
  assert.deepEqual(selectedCardIds(browser.app.innerHTML), []);
});

test('browser entry point still reaches Hot Seat setup and starts a round', async () => {
  const browser = await loadBrowserGame();

  browser.actions.get('hotseatSetup').onclick({});
  assert.match(browser.app.innerHTML, /<h1 class="screen-title">Hot Seat<\/h1>/);
  assert.match(browser.app.innerHTML, /class="app-bar"/);
  assert.match(browser.app.innerHTML, /CPU players/);
  assert.match(browser.app.innerHTML, /human-only table/);
  assert.ok(browser.actions.has('startHotseat'));

  browser.actions.get('startHotseat').onclick({});
  assert.match(browser.app.innerHTML, /class="handoff-screen"/);
  assert.ok(browser.actions.has('revealHand'));
  browser.actions.get('revealHand').onclick({});
  assert.match(browser.app.innerHTML, /class="screen game-screen"/);
  assert.match(browser.app.innerHTML, /3s & 7s · Hot Seat/);
  assert.match(browser.app.innerHTML, /7 cards/);
  browser.actions.get('hint').onclick({});
  browser.actions.get('play').onclick({});
  assert.match(browser.app.innerHTML, /class="handoff-screen"/);
  browser.actions.get('revealHand').onclick({});
  assert.match(browser.app.innerHTML, /Pass \+ Draw/);
  browser.actions.get('pass').onclick({});
  assert.match(browser.app.innerHTML, /class="handoff-screen"/);
  for (let responder = 0; responder < 2; responder += 1) {
    browser.actions.get('revealHand').onclick({});
    browser.actions.get('pass').onclick({});
    assert.match(browser.app.innerHTML, /class="handoff-screen"/);
  }
  browser.actions.get('revealHand').onclick({});
  browser.actions.get('hint').onclick({});
  browser.actions.get('play').onclick({});
  browser.actions.get('revealHand').onclick({});
  assert.match(browser.app.innerHTML, /8 cards/, 'the first passer should return with one drawn card');
});

test('Hot Seat CPU controls enforce the four-player table limit', async () => {
  const browser = await loadBrowserGame();
  browser.actions.get('hotseatSetup').onclick({});

  let oneHuman = browser.buttons.find(button => button.dataset.action === 'setHumans' && button.dataset.count === '1');
  oneHuman.onclick({ currentTarget: oneHuman });
  let threeCpus = browser.buttons.find(button => button.dataset.action === 'setHotseatCpus' && button.dataset.count === '3');
  threeCpus.onclick({ currentTarget: threeCpus });
  assert.match(browser.app.innerHTML, /1 human · 3 CPUs · 4\/4 seated/);

  let threeHumans = browser.buttons.find(button => button.dataset.action === 'setHumans' && button.dataset.count === '3');
  threeHumans.onclick({ currentTarget: threeHumans });
  assert.match(browser.app.innerHTML, /3 humans · 1 CPU · 4\/4 seated/);
  assert.doesNotMatch(browser.app.innerHTML, /data-action="setHotseatCpus" data-count="2"/);

  let zeroCpus = browser.buttons.find(button => button.dataset.action === 'setHotseatCpus' && button.dataset.count === '0');
  zeroCpus.onclick({ currentTarget: zeroCpus });
  assert.match(browser.app.innerHTML, /3 humans · 0 CPUs · 3\/4 seated/);
});

test('browser entry point renders Friends, Join, Rules, and Settings app screens', async () => {
  let browser = await loadBrowserGame();
  browser.actions.get('friendsMenu').onclick({});
  assert.match(browser.app.innerHTML, /<h1 class="screen-title">Friends<\/h1>/);
  assert.ok(browser.actions.has('createRoomShell'));
  assert.ok(browser.actions.has('joinRoomScreen'));

  browser.actions.get('joinRoomScreen').onclick({});
  assert.match(browser.app.innerHTML, /<h1 class="screen-title">Join Room<\/h1>/);
  assert.match(browser.app.innerHTML, /data-join-code/);

  browser = await loadBrowserGame();
  browser.actions.get('rules').onclick({});
  assert.match(browser.app.innerHTML, /<h1 class="screen-title">Rules<\/h1>/);
  assert.match(browser.app.innerHTML, /Round 4/);
  assert.match(browser.app.innerHTML, /Starting hand/);
  assert.match(browser.app.innerHTML, /Draw exactly 1 card/);
  assert.match(browser.app.innerHTML, /left of the dealer/);

  browser = await loadBrowserGame();
  browser.actions.get('settingsMenu').onclick({});
  assert.match(browser.app.innerHTML, /<h1 class="screen-title">Settings<\/h1>/);
  assert.ok(browser.actions.has('toggleSound'));
  assert.ok(browser.actions.has('toggleHaptics'));
  assert.ok(browser.actions.has('toggleDoubleOrNothing'));
  assert.match(browser.app.innerHTML, /Double or Nothing/);
  browser.actions.get('toggleDoubleOrNothing').onclick({});
  assert.equal(
    JSON.parse(browser.storage.get('three-seven.settings.v1')).doubleOrNothing,
    true
  );
  assert.doesNotMatch(browser.app.innerHTML, /🔊|🔇|📳|📴/);
});

test('browser entry point uses its companion-server origin automatically', async () => {
  const browser = await loadBrowserGame({
    protocol: 'https:',
    origin: 'https://three-seven.example.ts.net'
  });

  browser.actions.get('friendsMenu').onclick({});

  assert.match(browser.app.innerHTML, /Live rooms ready/);
  assert.match(
    browser.app.innerHTML,
    /value="https:\/\/three-seven\.example\.ts\.net"/
  );
});

test('browser entry point restores a persisted room with a rotated token', async () => {
  const serverUrl = 'https://three-seven.example.ts.net';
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
        'three-seven.multiplayer.client.v1': clientId,
        'three-seven.multiplayer.session.v1': JSON.stringify({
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
    JSON.parse(browser.storage.get('three-seven.multiplayer.session.v1')).token,
    'rotated-private-token'
  );
  assert.match(browser.app.innerHTML, /Room Lobby/);
  assert.match(browser.app.innerHTML, /class="lobby-action-dock"/);
  assert.match(browser.app.innerHTML, /class="room-code"/);
});

test('browser entry point renders scored round and shared final standings sheets', async () => {
  const serverUrl = 'https://three-seven.example.ts.net';
  const sockets = [];
  class FakeWebSocket {
    static OPEN = 1;
    constructor(url) { this.url = url; this.readyState = 1; sockets.push(this); }
    close() {}
    send() {}
  }
  const browser = await loadBrowserGame(
    { protocol: 'https:', origin: serverUrl },
    {
      initialStorage: {
        'three-seven.multiplayer.client.v1': 'client_results_123',
        'three-seven.multiplayer.session.v1': JSON.stringify({
          serverUrl,
          roomCode: 'R7S3T',
          clientId: 'client_results_123',
          token: 'private-token',
          playerName: 'Ari',
          isHost: false
        })
      },
      WebSocketImpl: FakeWebSocket,
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        async json() {
          return { ok: true, roomCode: 'R7S3T', seat: 1, isHost: false, token: 'rotated-token' };
        }
      })
    }
  );
  await waitFor(() => sockets.length === 1);
  sockets[0].onopen();

  const players = [
    { seat: 1, name: 'Ari', avatar: 'AR', type: 'human', connected: true, finished: true, place: 1, cardCount: 0, score: 10, placementHistory: [1, 2, 1] },
    { seat: 2, name: 'Bo', avatar: 'BO', type: 'human', connected: true, finished: true, place: 2, cardCount: 0, score: 8, placementHistory: [2, 1, 2] }
  ];
  sockets[0].onmessage({ data: JSON.stringify({
    type: 'match_state',
    hand: [],
    state: { round: 3, roundOver: true, matchOver: false, activeSeat: null, players, placements: [1, 2], currentLead: null, openingRequired: false, lastMoveText: 'Round complete', log: ['Ari won the round'] }
  }) });
  assert.match(browser.app.innerHTML, /data-round="3"/);
  assert.match(browser.app.innerHTML, /class="network-results/);
  assert.match(browser.app.innerHTML, /Round 3 scored/);
  assert.match(browser.app.innerHTML, /class="next-round-preview"/);

  sockets[0].onmessage({ data: JSON.stringify({
    type: 'match_state',
    hand: [],
    state: { round: 3, roundOver: true, matchOver: false, mercyOfferPending: true, mercyLeaderSeat: 1, activeSeat: null, players, placements: [1, 2], currentLead: null, openingRequired: false, lastMoveText: 'Mercy decision', log: ['Ari clinched the match'] }
  }) });
  assert.match(browser.app.innerHTML, /Mercy rule decision/);
  assert.ok(browser.actions.has('networkMercyAccept'));
  assert.ok(browser.actions.has('networkMercyDecline'));

  sockets[0].onmessage({ data: JSON.stringify({
    type: 'match_state',
    hand: [],
    state: { round: 4, roundOver: true, matchOver: true, activeSeat: null, players, placements: [1, 2], winners: [1, 2], finalStandings: [1, 2], currentLead: null, openingRequired: false, lastMoveText: 'Match complete', log: ['Shared win'] }
  }) });
  assert.match(browser.app.innerHTML, /Final standings/);
  assert.equal((browser.app.innerHTML.match(/result-row winner/g) || []).length, 2);
  assert.doesNotMatch(browser.app.innerHTML, /👑/);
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
  const buttons = [];
  const cards = [];
  const app = {
    innerHTML: '',
    insertAdjacentHTML() {},
    querySelector() {
      return null;
    },
    querySelectorAll(selector) {
      if (selector === '[data-action]') {
        actions.clear();
        buttons.length = 0;
        for (const match of this.innerHTML.matchAll(/<button[^>]*data-action="([^"]+)"[^>]*>/g)) {
          const countMatch = match[0].match(/data-count="([^"]+)"/);
          const button = {
            dataset: { action: match[1], ...(countMatch ? { count: countMatch[1] } : {}) },
            onclick: null
          };
          actions.set(match[1], button);
          buttons.push(button);
        }
        return [...buttons];
      }
      if (selector === '[data-card]') {
        cards.length = 0;
        for (const match of this.innerHTML.matchAll(/<div class="([^"]*\bcard\b[^"]*)"[^>]*data-card="([^"]+)"[^>]*>/g)) {
          cards.push({
            dataset: { card: match[2] },
            selectable: match[1].split(/\s+/).includes('selectable'),
            onclick: null,
            onkeydown: null
          });
        }
        return [...cards];
      }
      return [];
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
    ThreeSevenRules: rules,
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
    CardcadePresentation: presentation,
    setTimeout() {
      return 1;
    },
    clearTimeout() {},
    console
  };
  if (fetchImpl) globals.fetch = fetchImpl;
  if (WebSocketImpl) globals.WebSocket = WebSocketImpl;
  const context = vm.createContext(globals);

  new vm.Script(inlineScripts[0][1], { filename: 'ThreeSeven.html' }).runInContext(context);
  return { app, actions, buttons, cards, storage };
}

function selectedCardIds(html) {
  return [...html.matchAll(/<div class="[^"]*\bcard\b[^"]*\bselected\b[^"]*"[^>]*data-card="([^"]+)"/g)].map(match => match[1]);
}

async function waitFor(predicate, timeoutMs = 1_000) {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('Timed out waiting for condition.');
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}
