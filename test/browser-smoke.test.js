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

async function loadBrowserGame(browserLocation = { protocol: 'file:', origin: 'null' }) {
  const html = await readFile(htmlUrl, 'utf8');
  assert.match(html, /<script src="\.\/shared\/rules\.js"><\/script>/);

  const inlineScripts = [...html.matchAll(/<script>\s*([\s\S]*?)<\/script>/g)];
  assert.equal(inlineScripts.length, 1);

  const actions = new Map();
  const app = {
    innerHTML: '',
    insertAdjacentHTML() {},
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
  const storage = new Map();
  const context = vm.createContext({
    ThirteenRules: rules,
    document: {
      getElementById(id) {
        if (id === 'app') return app;
        if (id === 'toast') return toast;
        return null;
      }
    },
    localStorage: {
      getItem(key) {
        return storage.has(key) ? storage.get(key) : null;
      },
      setItem(key, value) {
        storage.set(key, String(value));
      }
    },
    navigator: {},
    location: browserLocation,
    setTimeout() {
      return 1;
    },
    clearTimeout() {},
    console
  });

  new vm.Script(inlineScripts[0][1], { filename: 'Thirteen.html' }).runInContext(context);
  return { app, actions };
}
