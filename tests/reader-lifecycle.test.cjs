const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const { createContext, runInContext } = require('node:vm');

const SHARED = '__epub_reader_shared__';
const BOOK = '__epub_reader_book__';
const source = file => readFileSync(join(__dirname, file), 'utf8');
const flush = () => new Promise(resolve => setImmediate(resolve));

function setup({ body = {}, hidden = false, enabled = true, readBook, url = 'https://reader.example/' } = {}) {
  const callbacks = {};
  const display = {};
  const toggle = { setAttribute() {} };
  const menu = { hidden: true, children: [], querySelector() {}, replaceChildren() {} };
  const bar = {
    style: { setProperty() {} },
    querySelector(id) {
      return { '#epub-text-display': display, '#epub-chapter-toggle': toggle, '#epub-chapter-menu': menu }[id];
    },
  };
  const book = { id: 'book', index: 0 };
  const metadata = { [SHARED]: { active: true, book } };
  let savedBook = { id: book.id, lines: ['First line'], chapters: [] };
  const session = {};
  const reads = [];
  const idle = new Map();
  let idleId = 0;
  const on = type => ({ addListener: callback => { callbacks[type] = callback; } });
  const window = {
    addEventListener(type, callback) { callbacks[type] = callback; },
    requestIdleCallback(callback) { idle.set(++idleId, callback); return idleId; },
    cancelIdleCallback(id) { idle.delete(id); },
  };
  const document = { body, hidden, readyState: 'loading', addEventListener: window.addEventListener };
  const local = {
    async get(key) {
      reads.push(key);
      if (key === BOOK) return { [BOOK]: await (readBook ? readBook(savedBook) : savedBook) };
      return metadata;
    },
    async set(data) {
      Object.assign(metadata, data);
      callbacks.storage?.({ [SHARED]: { newValue: metadata[SHARED] } }, 'local');
    },
  };
  const chrome = {
    storage: {
      local, onChanged: on('storage'),
      session: {
        async get() { return { ...session }; },
        async set(data) { Object.assign(session, data); },
      },
    },
    action: { onClicked: on('toolbar') },
    tabs: {
      async query() { return [{ id: 1 }]; },
      async sendMessage(tabId, message) { callbacks.tabMessage?.(message); },
    },
    runtime: {
      onMessage: on('workerMessage'), onStartup: on('startup'),
    },
  };
  const worker = createContext({
    chrome, console, URL,
    importScripts(file) { runInContext(source(`../${file}`), worker); },
  });
  runInContext(source('../background.js'), worker);
  const pageChrome = {
    storage: chrome.storage,
    runtime: {
      onMessage: on('tabMessage'),
      sendMessage(message) {
        return new Promise(resolve => {
          const waiting = callbacks.workerMessage(message, { tab: { id: 1 }, url }, resolve);
          if (!waiting) resolve();
        });
      },
    },
  };
  const readerBar = () => bar;
  const code = source('../reader-site.js') + '\n' + source('../content.js') + '\ncreateReaderBar = mockReaderBar;';
  return {
    document, reads, display, callbacks, metadata,
    async start() {
      if (enabled) {
        // Start with a toolbar click in another document before this one exists.
        metadata[SHARED].active = false;
        await callbacks.toolbar({ id: 1, url: 'https://reader.example/' });
      }
      runInContext(code, createContext({
        chrome: pageChrome, window, document, mockReaderBar: readerBar, console, URL, location: new URL(url),
        setTimeout: () => 1, clearTimeout() {},
        MutationObserver: class {
          constructor(callback) { callbacks.bodyChanged = callback; }
          observe() {}
          disconnect() {}
        },
      }));
      await flush();
    },
    finishPage() {
      document.readyState = 'complete';
      callbacks.load?.();
    },
    async runIdle() {
      const work = [...idle.values()];
      idle.clear();
      work.forEach(callback => callback());
      await flush();
    },
    async changeBook(book) {
      savedBook = book;
      await local.set({ [SHARED]: { book: { id: book.id, index: 0 } } });
    },
  };
}

test('a new browser session ignores a persisted ON flag and keeps the saved book', async () => {
  const page = setup({ enabled: false });
  await page.start();
  assert.equal(page.display.innerText, undefined);
  assert.equal(page.metadata[SHARED].book.id, 'book');
});

test('the bar appears when the body arrives and prefetches once after load and idle', async () => {
  const page = setup({ body: null });
  await page.start();
  page.document.body = {};
  page.callbacks.bodyChanged?.();
  assert.match(page.display.innerText, /^https:/);
  assert.equal(page.reads.includes(BOOK), false);
  page.finishPage();
  assert.equal(page.reads.includes(BOOK), false);
  await page.runIdle();
  assert.match(page.display.innerText, /^https:/);
  page.callbacks.keydown({ code: 'Numpad0' });
  assert.equal(page.display.innerText, 'First line');
  assert.equal(page.reads.filter(key => key === BOOK).length, 1);
});

test('Numpad0 before page load waits for prefetch and reveals the line when ready', async () => {
  const page = setup();
  await page.start();
  page.callbacks.keydown({ code: 'Numpad0' });
  assert.equal(page.display.innerText, 'Loading...');
  assert.equal(page.reads.includes(BOOK), false);
  page.finishPage();
  await page.runIdle();
  assert.equal(page.display.innerText, 'First line');
});

test('hidden tabs cancel queued reads and reschedule them when shown', async () => {
  const page = setup();
  await page.start();
  page.finishPage();
  page.document.hidden = true;
  page.callbacks.visibilitychange();
  await page.runIdle();
  assert.equal(page.reads.includes(BOOK), false);
  page.document.hidden = false;
  page.callbacks.visibilitychange();
  await page.runIdle();
  assert.equal(page.reads.filter(key => key === BOOK).length, 1);
});

test('a storage read that finishes after a book change cannot replace the new book', async () => {
  let finishOldRead;
  const page = setup({
    readBook: book => book.id === 'book'
      ? new Promise(resolve => { finishOldRead = () => resolve(book); })
      : book,
  });
  await page.start();
  page.finishPage();
  await page.runIdle();
  await page.changeBook({ id: 'replacement', lines: ['Replacement line'], chapters: [] });
  await page.runIdle();
  page.callbacks.keydown({ code: 'Numpad0' });
  assert.equal(page.display.innerText, 'Replacement line');
  finishOldRead();
  await flush();
  assert.equal(page.display.innerText, 'Replacement line');
});

test('toolbar opens reading mode and back-forward restoration returns to the screensaver', async () => {
  const page = setup({ enabled: false });
  page.metadata[SHARED].active = false;
  await page.start();
  await page.callbacks.toolbar({ id: 1, url: 'https://reader.example/' });
  assert.equal(page.display.innerText, 'Loading...');
  page.finishPage();
  await page.runIdle();
  assert.equal(page.display.innerText, 'First line');
  page.callbacks.pagehide?.({ persisted: true });
  page.callbacks.pageshow({ persisted: true });
  await flush();
  assert.match(page.display.innerText, /^https:/);
});

test('excluded government and mail hosts never start the reader in an active session', async () => {
  for (const url of [
    'https://agency.go.kr/',
    'https://portal.agency.go.kr:8443/',
    'https://MAIL.KOREA.KR./',
    'https://kmmbox.korea.kr/',
  ]) {
    const page = setup({ url });
    await page.start();
    page.finishPage();
    await page.runIdle();
    assert.equal(page.display.innerText, undefined, url);
    assert.deepEqual(page.reads, [], url);
    assert.equal(page.callbacks.keydown, undefined, url);
  }
});

test('a toolbar click on an excluded host leaves the shared activation unchanged', async () => {
  const page = setup({ url: 'https://reader.example/', enabled: false });
  await page.start();
  for (const url of ['https://mail.korea.kr/', 'http://reader.example/', 'https://10.0.0.1/', 'https://portal.internal/']) {
    await page.callbacks.toolbar({ id: 2, url });
    await page.callbacks.pageshow({ persisted: true });
    await flush();
    assert.equal(page.display.innerText, undefined, url);
  }
});

test('HTTP never starts the reader, including on public DNS names', async () => {
  for (const url of ['http://106.0.2.245/sso/ssoProcess.do', 'http://reader.example/']) {
    const page = setup({ url });
    await page.start();
    assert.equal(page.display.innerText, undefined, url);
    assert.deepEqual(page.reads, [], url);
  }
});

test('HTTPS on an IP or a local hostname never starts the reader', async () => {
  for (const url of [
    'https://106.0.2.245:8443/sso/',
    'https://10.0.0.1/',
    'https://127.1/',
    'https://[::1]/',
    'https://[fd00::1]:8443/',
    'https://localhost/',
    'https://myapp.localhost/',
    'https://intranet/',
    'https://portal.local./',
    'https://portal.internal/',
    'https://router.home.arpa/',
  ]) {
    const page = setup({ url });
    await page.start();
    assert.equal(page.display.innerText, undefined, url);
    assert.deepEqual(page.reads, [], url);
  }
});

test('a local file can still show the reader', async () => {
  const page = setup({ url: 'file:///tmp/reader.html' });
  await page.start();
  assert.match(page.display.innerText, /^https:/);
});

test('ordinary .kr hosts and URLs that only resemble an exclusion allow the reader', async () => {
  for (const url of [
    'https://example.kr/',
    'https://news.example.co.kr/',
    'https://www.korea.kr/',
    'https://sub.mail.korea.kr/',
    'https://agency.go.kr.example.com/archive/mail.korea.kr',
  ]) {
    const page = setup({ url });
    await page.start();
    assert.match(page.display.innerText, /^https:/, url);
  }
});
