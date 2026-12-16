const STORAGE_KEY_READER = "__epub_reader_shared__";
const STORAGE_KEY_BOOK = "__epub_reader_book__";
const LEGACY_STATE_KEY = "__epub_reader_state__";
const LEGACY_EPUB_KEY = "__epub_reader_file__";
const LEGACY_NAV_KEY = "__epub_reader_navigating__";

let pendingUpdate = Promise.resolve();

function updateReader(update) {
  // 툴바 클릭과 여러 탭의 이동 요청을 순서대로 저장한다.
  const operation = pendingUpdate.then(async () => {
    const result = await chrome.storage.local.get(STORAGE_KEY_READER);
    return update(result[STORAGE_KEY_READER] ?? { active: false, book: null });
  });
  pendingUpdate = operation.catch(() => {});
  return operation;
}

function progressKey(name) {
  return `__epub_reader_progress__:${name}`;
}

async function openBook(reader, { book, fromLegacyCache }) {
  if (fromLegacyCache && reader.book) return;

  const { name, lines, chapters } = book;
  const key = progressKey(name);
  const saved = await chrome.storage.local.get([key, name, LEGACY_STATE_KEY]);
  const previous = saved[LEGACY_STATE_KEY];
  const legacyIndex = previous?.currentFileName === name ? previous.currentIndex : -1;
  const savedIndex = saved[key] ?? saved[name] ?? legacyIndex;
  const index = Number.isInteger(savedIndex) ? Math.max(-1, Math.min(savedIndex, lines.length - 1)) : -1;
  const id = crypto.randomUUID();

  await chrome.storage.local.set({
    [STORAGE_KEY_BOOK]: { id, lines, chapters },
    [STORAGE_KEY_READER]: { ...reader, book: { id, name, index, lineCount: lines.length } },
    [key]: index,
  });
  await chrome.storage.local.remove([LEGACY_STATE_KEY, LEGACY_EPUB_KEY, LEGACY_NAV_KEY])
    .catch(console.warn);
}

async function moveReader(reader, { bookId, direction, index }) {
  const book = reader.book;
  if (!reader.active || book?.id !== bookId) return;

  const requestedIndex = direction ? book.index + direction : index;
  const nextIndex = Math.max(0, Math.min(requestedIndex, book.lineCount - 1));
  if (!Number.isInteger(nextIndex) || nextIndex === book.index) return;

  // 첫 줄을 아직 열지 않은 상태에서 뒤로 이동해도 표지를 유지한다.
  if (direction === -1 && book.index < 0) return;

  await chrome.storage.local.set({
    [STORAGE_KEY_READER]: { ...reader, book: { ...book, index: nextIndex } },
    [progressKey(book.name)]: nextIndex,
  });
}

function toggleReader() {
  return updateReader(reader => chrome.storage.local.set({
    [STORAGE_KEY_READER]: { ...reader, active: !reader.active },
  })).catch(console.error);
}

chrome.action.onClicked.addListener(toggleReader);

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (!sender.tab) return;
  const update = request.action === "openBook" ? openBook :
    request.action === "moveReader" ? moveReader : null;
  if (!update) return;

  updateReader(reader => update(reader, request))
    .then(() => sendResponse({ ok: true }))
    .catch(error => sendResponse({ ok: false, error: error.message }));
  return true;
});
