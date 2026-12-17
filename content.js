let reader = { book: null };
let readerBar;
let bodyObserver;
let loadedBook;
let loadingBookId;
let isReaderActive = false;
let isVisible = false;
let isTextHidden = true;
let isOpeningFile = false;
let legacyLoadAttempted = false;
let isLoadingLegacyBook = false;
let displayError = "";
let autoHideTimer = null;
let readerRevision = 0;
let activationRevision = 0;
let hasReaderState = false;
let pageLoaded = document.readyState === 'complete';
let bookIdleCallback = null;

const STEALTH_URL = "https://developer.mozilla.org/ko/docs/Web/JavaScript/Reference/Global_Objects/Array/slice";
const STORAGE_KEY_READER = "__epub_reader_shared__";
const STORAGE_KEY_BOOK = "__epub_reader_book__";
const LEGACY_EPUB_KEY = "__epub_reader_file__";
const BLOCK_LINE_SELECTOR = 'p, h1, h2, h3, h4, h5, h6, li, blockquote';
const AUTO_HIDE_DELAY_MS = 8000;
const BOOK_IDLE_TIMEOUT_MS = 1500;

function handleReaderKeydown(e) {
  if (!isVisible) return;

  const isArrow = e.key === "ArrowLeft" || e.key === "ArrowRight";
  if (!isTextHidden && isArrow) {
    e.preventDefault();
    e.stopPropagation();
  }

  if (e.code === "Numpad0") {
    isTextHidden = !isTextHidden;
    updateDisplay();
    scheduleAutoHide();
    return;
  }

  if (!isArrow || !canMoveReader()) return;

  if (!readerBar.querySelector('#epub-chapter-menu').hidden) return;

  if (e.target === readerBar.querySelector('#epub-chapter-toggle')) {
    e.target.blur();
  } else if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.isContentEditable) {
    return;
  }

  moveReader({ direction: e.key === "ArrowRight" ? 1 : -1 });
}

const LINE_SPLIT_LENGTH = 75;

function splitLongLine(line, maxLength = LINE_SPLIT_LENGTH) {
  const trimmed = line.trim();
  if (!trimmed) return [];

  const chunks = [];
  const words = trimmed.split(/\s+/);
  let currentLine = '';

  const pushLongWordChunks = (word) => {
    for (let i = 0; i < word.length; i += maxLength) {
      chunks.push(word.substring(i, i + maxLength));
    }
  };

  for (const word of words) {
    if (word.length > maxLength) {
      if (currentLine) {
        chunks.push(currentLine);
        currentLine = '';
      }
      pushLongWordChunks(word);
      continue;
    }

    if (!currentLine) {
      currentLine = word;
      continue;
    }

    const nextLine = `${currentLine} ${word}`;
    if (nextLine.length <= maxLength) {
      currentLine = nextLine;
    } else {
      chunks.push(currentLine);
      currentLine = word;
    }
  }

  if (currentLine) chunks.push(currentLine);
  return chunks;
}

function normalizeLine(text) {
  return text.replace(/\s+/g, ' ').trim();
}

function isUsableLine(line) {
  return line.length > 1 && line !== "\u00A0";
}

function extractOriginalLines(doc) {
  const blockNodes = Array.from(doc.body.querySelectorAll(BLOCK_LINE_SELECTOR));

  if (blockNodes.length > 0) {
    return blockNodes
      .map(node => normalizeLine(node.innerText || node.textContent || ''))
      .filter(isUsableLine);
  }

  return (doc.body.innerText || doc.body.textContent || '')
    .split(/\n/)
    .map(normalizeLine)
    .filter(isUsableLine);
}

function clearAutoHideTimer() {
  if (autoHideTimer) {
    clearTimeout(autoHideTimer);
    autoHideTimer = null;
  }
}

function scheduleAutoHide() {
  clearAutoHideTimer();
  if (!isVisible || isTextHidden || document.hidden) return;
  if (!displayError && reader.book && loadedBook?.id !== reader.book.id) return;

  autoHideTimer = setTimeout(() => {
    autoHideTimer = null;
    if (!isVisible || isTextHidden || document.hidden) return;
    isTextHidden = true;
    updateDisplay();
  }, AUTO_HIDE_DELAY_MS);
}

function closeChapterMenu(restoreFocus = false) {
  const menu = readerBar?.querySelector('#epub-chapter-menu');
  if (!menu || menu.hidden) return;
  const toggle = readerBar.querySelector('#epub-chapter-toggle');
  menu.style.setProperty('display', 'none', 'important');
  menu.hidden = true;
  toggle.setAttribute('aria-expanded', 'false');
  if (restoreFocus) toggle.focus();
}

function createChapterControl() {
  const control = document.createElement('div');
  control.style.cssText = 'position: relative !important; width: 70px !important; height: 100% !important; flex: 0 0 70px !important; margin-left: 5px !important;';
  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.id = 'epub-chapter-toggle';
  toggle.textContent = 'ID ▾';
  toggle.setAttribute('aria-label', '챕터 목차');
  toggle.setAttribute('aria-controls', 'epub-chapter-menu');
  toggle.setAttribute('aria-expanded', 'false');
  toggle.style.cssText = 'border: 0 !important; background: transparent !important; color: #666 !important; font: 11px monospace !important; width: 100% !important; height: 100% !important; padding: 0 !important; cursor: pointer !important;';

  const menu = document.createElement('nav');
  menu.id = 'epub-chapter-menu';
  menu.hidden = true;
  menu.setAttribute('aria-label', '챕터 목차');
  menu.style.cssText = `
    display: none !important;
    position: absolute !important;
    bottom: calc(100% + 5px) !important;
    left: 0 !important;
    width: min(280px, calc(100vw - 60px)) !important;
    max-height: min(320px, calc(100vh - 44px)) !important;
    overflow-y: auto !important;
    overscroll-behavior: contain !important;
    padding: 4px !important;
    box-sizing: border-box !important;
    border: 1px solid #ddd !important;
    border-radius: 6px !important;
    background: #fff !important;
    box-shadow: 0 4px 16px #0002 !important;
  `;

  toggle.onclick = () => {
    if (menu.hidden) {
      if (!canMoveReader()) return;
      if (!menu.firstElementChild) {
        const entries = document.createDocumentFragment();
        for (const [position, chapter] of loadedBook.chapters.entries()) {
          entries.append(createChapterEntry(chapter, position));
        }
        menu.replaceChildren(entries);
        updateDisplay();
      }
      menu.hidden = false;
      menu.style.setProperty('display', 'block', 'important');
      toggle.setAttribute('aria-expanded', 'true');
      menu.querySelector('[aria-current="true"]')?.focus();
      scheduleAutoHide();
    } else {
      closeChapterMenu();
    }
  };

  menu.onclick = (event) => {
    const entry = event.target.closest('button[data-index]');
    if (!entry) return;
    closeChapterMenu(true);
    moveReader({ index: Number(entry.dataset.index) });
  };

  control.addEventListener('keydown', (event) => {
    if (menu.hidden) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeChapterMenu(true);
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      event.stopPropagation();
      const next = event.key === 'ArrowDown' ? event.target.nextElementSibling : event.target.previousElementSibling;
      if (event.target === toggle) menu.querySelector('[aria-current="true"]')?.focus();
      else next?.focus();
      scheduleAutoHide();
    }
  });

  document.addEventListener('pointerdown', event => {
    if (!control.contains(event.target)) closeChapterMenu();
  }, true);
  control.addEventListener('focusout', event => {
    if (!control.contains(event.relatedTarget)) closeChapterMenu();
  });

  control.append(toggle, menu);
  return control;
}

function createChapterEntry(chapter, position) {
  const entry = document.createElement('button');
  entry.type = 'button';
  entry.dataset.index = chapter.index;
  entry.style.cssText = `
    display: grid !important;
    grid-template-columns: auto minmax(0, 1fr) auto !important;
    gap: 8px !important;
    align-items: start !important;
    width: 100% !important;
    padding: 7px 8px !important;
    box-sizing: border-box !important;
    border: 0 !important;
    border-radius: 4px !important;
    background: transparent !important;
    color: #444 !important;
    font: 12px/1.4 sans-serif !important;
    text-align: left !important;
    white-space: normal !important;
    overflow-wrap: anywhere !important;
    cursor: pointer !important;
  `;
  const number = document.createElement('span');
  number.textContent = `ID ${position + 1}`;
  const title = document.createElement('span');
  title.textContent = chapter.title === number.textContent ? "" : (chapter.title ?? "");
  const check = document.createElement('span');
  check.textContent = '✓';
  check.setAttribute('aria-hidden', 'true');
  check.style.visibility = 'hidden';
  entry.append(number, title, check);
  return entry;
}

function showCurrentChapter(entry, isCurrent) {
  if (!entry) return;
  if (isCurrent) entry.setAttribute('aria-current', 'true');
  else entry.removeAttribute('aria-current');
  entry.style.setProperty('background', isCurrent ? '#eee' : 'transparent', 'important');
  entry.lastElementChild.style.visibility = isCurrent ? 'visible' : 'hidden';
}

function createReaderBar() {
  const readerBar = document.createElement('div');
  readerBar.id = 'stealth-epub-reader-bar';

  readerBar.style.cssText = `
    position: fixed !important;
    bottom: 0 !important;
    left: 0 !important;
    width: 100% !important;
    height: 30px !important;
    background-color: #ffffff !important;
    z-index: 9999999 !important;
    align-items: center !important;
    border-top: 1px solid #ddd !important;
    box-sizing: border-box !important;
    user-select: none !important;
  `;

  const fileInput = document.createElement('input');
  fileInput.type = 'file';
  fileInput.id   = 'epub-upload-hidden';
  fileInput.accept = '.epub,.pdf';
  fileInput.style.display = 'none';

  const uploadLabel = document.createElement('label');
  uploadLabel.htmlFor   = 'epub-upload-hidden';
  uploadLabel.innerText = '+';
  uploadLabel.style.cssText = 'cursor: pointer !important; font-weight: bold !important; padding: 0 15px !important; font-size: 16px !important; color: #888 !important; border-right: 1px solid #eee !important; height: 100% !important; display: flex !important; align-items: center !important; flex-shrink: 0 !important;';

  const chapterControl = createChapterControl();

  const textDisplay = document.createElement('div');
  textDisplay.id = 'epub-text-display';
  textDisplay.style.cssText = `
    flex-grow: 1 !important;
    cursor: pointer !important;
    padding: 0 20px !important;
    overflow: hidden !important;
    white-space: nowrap !important;
    text-overflow: ellipsis !important;
    text-align: left !important;
    height: 100% !important;
    display: flex !important;
    align-items: center !important;
    justify-content: flex-start !important;
    color: #555555 !important;
    font-size: 12px !important;
    font-family: monospace, sans-serif !important;
  `;
  textDisplay.onclick = (e) => {
    const rect = textDisplay.getBoundingClientRect();
    const direction = e.clientX - rect.left > rect.width / 3 ? 1 : -1;
    moveReader({ direction });
  };

  readerBar.append(fileInput, uploadLabel, chapterControl, textDisplay);
  document.body.appendChild(readerBar);

  fileInput.onchange = async () => {
    const file = fileInput.files[0];
    if (!file || isOpeningFile) return;

    isOpeningFile = true;
    fileInput.disabled = true;
    displayError = "";
    refreshReader();

    try {
      await openBook(file.name, await file.arrayBuffer());
    } catch (error) {
      displayError = error.message;
    } finally {
      fileInput.value = "";
      fileInput.disabled = false;
      isOpeningFile = false;
      refreshReader();
    }
  };

  return readerBar;
}

function resolveArchivePath(reference, sourcePath) {
  if (!reference) return null;
  try {
    const origin = 'https://epub.invalid';
    const base = sourcePath.split('/').map(encodeURIComponent).join('/');
    const url = new URL(reference, origin + '/' + base);
    return url.origin === origin ? decodeURIComponent(url.pathname.slice(1)) : null;
  } catch {
    return null;
  }
}

async function readChapterTitles(zip, opfPath, manifestItems, spine) {
  const titles = new Map();
  const nav = manifestItems.find(item => item.getAttribute('properties')?.split(/\s+/).includes('nav'));
  const ncx = manifestItems.find(item => item.getAttribute('id') === spine.getAttribute('toc')) ??
    manifestItems.find(item => item.getAttribute('media-type') === 'application/x-dtbncx+xml');

  function addTitle(reference, title, sourcePath) {
    const path = resolveArchivePath(reference, sourcePath);
    const label = normalizeLine(title ?? "");
    if (path && label && !titles.has(path)) titles.set(path, label);
  }

  const navPath = resolveArchivePath(nav?.getAttribute('href'), opfPath);
  const navFile = navPath && zip.file(navPath);
  if (navFile) {
    const doc = new DOMParser().parseFromString(await navFile.async('string'), 'application/xhtml+xml');
    const toc = Array.from(doc.querySelectorAll('nav')).find(node =>
      node.getAttributeNS('http://www.idpf.org/2007/ops', 'type')?.split(/\s+/).includes('toc')
    );
    for (const link of toc?.querySelectorAll('a[href]') ?? []) {
      const title = normalizeLine(link.textContent) || link.getAttribute('title') || link.querySelector('img[alt]')?.getAttribute('alt');
      addTitle(link.getAttribute('href'), title, navPath);
    }
  }

  const ncxPath = resolveArchivePath(ncx?.getAttribute('href'), opfPath);
  const ncxFile = ncxPath && zip.file(ncxPath);
  if (ncxFile) {
    const doc = new DOMParser().parseFromString(await ncxFile.async('string'), 'text/xml');
    for (const point of doc.querySelectorAll('navMap navPoint')) {
      addTitle(point.querySelector(':scope > content')?.getAttribute('src'),
        point.querySelector(':scope > navLabel > text')?.textContent, ncxPath);
    }
  }

  return titles;
}

async function parseEpub(arrayBuffer) {
  const zip = await JSZip.loadAsync(arrayBuffer);
  const containerText = await zip.file("META-INF/container.xml").async("string");
  const containerDoc  = new DOMParser().parseFromString(containerText, "text/xml");
  const opfPath       = containerDoc.querySelector("rootfile").getAttribute("full-path");
  const baseDir       = opfPath.substring(0, opfPath.lastIndexOf("/") + 1);

  const opfText = await zip.file(opfPath).async("string");
  const opfDoc  = new DOMParser().parseFromString(opfText, "text/xml");

  const manifestItems = Array.from(opfDoc.querySelectorAll("manifest > item"));
  const manifestHrefs = new Map(manifestItems.map(item => [item.getAttribute("id"), item.getAttribute("href")]));
  const spine = opfDoc.querySelector("spine");
  const spineIds = Array.from(spine.querySelectorAll("itemref"), ref => ref.getAttribute("idref"));
  const titles = await readChapterTitles(zip, opfPath, manifestItems, spine);

  const lines = [];
  const chapters = [];

  for (let i = 0; i < spineIds.length; i++) {
    const id       = spineIds[i];
    const href     = manifestHrefs.get(id);
    const filePath = resolveArchivePath(href, opfPath);
    const fileData = zip.file(baseDir + href) ?? (filePath && zip.file(filePath));
    if (!fileData) continue;

    const htmlContent = await fileData.async("string");
    const doc         = new DOMParser().parseFromString(htmlContent, "text/html");

    const originalLines = extractOriginalLines(doc);

    if (originalLines.length === 0) continue;
    chapters.push({ title: titles.get(filePath) ?? "", index: lines.length });
    for (const line of originalLines) {
      for (const chunk of splitLongLine(line, LINE_SPLIT_LENGTH)) lines.push(chunk);
    }
  }

  if (lines.length === 0) throw new Error("EPUB에서 읽을 텍스트를 찾지 못했습니다.");
  return { lines, chapters };
}

async function sendReaderRequest(request) {
  const response = await chrome.runtime.sendMessage(request);
  if (!response?.ok) throw new Error(response?.error ?? "리더 상태를 저장하지 못했습니다.");
  return response;
}

async function openBook(name, buffer, fromLegacyCache = false) {
  const book = await parseEpub(buffer);
  await sendReaderRequest({ action: "openBook", book: { name, ...book }, fromLegacyCache });
}

function canMoveReader() {
  return isVisible && !isTextHidden && !isOpeningFile &&
    loadedBook && loadedBook.id === reader.book?.id;
}

function moveReader(target) {
  if (!canMoveReader()) return;
  scheduleAutoHide();
  if (displayError) {
    displayError = "";
    updateDisplay();
  }
  sendReaderRequest({ action: "moveReader", bookId: loadedBook.id, ...target }).catch(error => {
    displayError = error.message;
    updateDisplay();
  });
}

function updateDisplay() {
  if (!readerBar) return;
  const display = readerBar.querySelector('#epub-text-display');
  const chapterToggle = readerBar.querySelector('#epub-chapter-toggle');
  const book = reader.book;
  const isBookReady = book && loadedBook?.id === book.id;

  chapterToggle.disabled = !isBookReady || isOpeningFile || isTextHidden;
  if (chapterToggle.disabled) closeChapterMenu();
  if (isTextHidden) {
    display.innerText = STEALTH_URL;
  } else if (isOpeningFile || (isLoadingLegacyBook && !book)) {
    display.innerText = "Loading...";
  } else if (displayError) {
    display.innerText = "Error: " + displayError;
  } else if (isBookReady) {
    display.innerText = loadedBook.lines[book.index] ?? book.name;
  } else {
    display.innerText = book ? "Loading..." : "Ready...";
  }

  if (isBookReady) {
    const position = Math.max(0, loadedBook.chapters.findLastIndex(marker => marker.index <= book.index));
    const menu = readerBar.querySelector('#epub-chapter-menu');
    const previous = menu.querySelector('[aria-current="true"]');
    const current = menu.children[position];
    chapterToggle.textContent = `ID ${position + 1} ▾`;
    chapterToggle.setAttribute('aria-label', `ID ${position + 1}, 챕터 목차`);
    if (previous !== current) {
      showCurrentChapter(previous, false);
      showCurrentChapter(current, true);
    }
  } else {
    chapterToggle.textContent = 'ID ▾';
    chapterToggle.setAttribute('aria-label', '챕터 목차');
  }
}

async function loadStoredBook(bookId) {
  loadingBookId = bookId;
  try {
    const result = await chrome.storage.local.get(STORAGE_KEY_BOOK);
    if (!isReaderActive || reader.book?.id !== bookId) return;

    const book = result[STORAGE_KEY_BOOK];
    if (book?.id !== bookId) throw new Error("저장한 작품을 불러오지 못했습니다.");
    loadedBook = book;
    displayError = "";
  } catch (error) {
    if (reader.book?.id === bookId) displayError = error.message;
  } finally {
    if (loadingBookId === bookId) loadingBookId = undefined;
    updateDisplay();
    if (reader.book?.id === bookId && !autoHideTimer) scheduleAutoHide();
  }
}

async function restoreLegacyBook() {
  legacyLoadAttempted = true;
  try {
    const result = await chrome.storage.local.get(LEGACY_EPUB_KEY);
    const file = result[LEGACY_EPUB_KEY];
    if (reader.book || !isReaderActive) return;
    if (isOpeningFile) {
      legacyLoadAttempted = false;
      return;
    }
    if (!file?.data) return;
    isLoadingLegacyBook = true;
    updateDisplay();
    const buffer = Uint8Array.from(atob(file.data), byte => byte.charCodeAt(0)).buffer;
    await openBook(file.name, buffer, true);
  } catch (error) {
    if (!reader.book) displayError = error.message;
  } finally {
    isLoadingLegacyBook = false;
    updateDisplay();
  }
}

function cancelBookLoad() {
  if (bookIdleCallback === null) return;
  window.cancelIdleCallback(bookIdleCallback);
  bookIdleCallback = null;
}

function canLoadBook() {
  if (!pageLoaded || !hasReaderState || !isVisible || document.hidden || isOpeningFile) return false;
  const bookId = reader.book?.id;
  return bookId
    ? bookId !== loadedBook?.id && bookId !== loadingBookId
    : !legacyLoadAttempted && !isLoadingLegacyBook;
}

function scheduleBookLoad() {
  if (bookIdleCallback !== null || !canLoadBook()) return;
  bookIdleCallback = window.requestIdleCallback(() => {
    bookIdleCallback = null;
    if (!canLoadBook()) return;
    if (reader.book) loadStoredBook(reader.book.id);
    else restoreLegacyBook();
  }, { timeout: BOOK_IDLE_TIMEOUT_MS });
}

function refreshReader() {
  if (!isReaderActive) {
    isVisible = false;
    bodyObserver?.disconnect();
    bodyObserver = undefined;
    cancelBookLoad();
    readerBar?.style.setProperty('display', 'none', 'important');
    closeChapterMenu();
    clearAutoHideTimer();
    return;
  }

  if (!document.body) {
    if (!bodyObserver) {
      bodyObserver = new MutationObserver(() => {
        if (document.body) refreshReader();
      });
      bodyObserver.observe(document, { childList: true, subtree: true });
    }
    return;
  }
  bodyObserver?.disconnect();
  bodyObserver = undefined;

  const wasVisible = isVisible;
  isVisible = true;
  readerBar ??= createReaderBar();
  readerBar.style.setProperty('display', 'flex', 'important');
  updateDisplay();
  scheduleBookLoad();
  if (!wasVisible) scheduleAutoHide();
}

function applyReaderState(state) {
  hasReaderState = true;
  if (reader.book?.id !== state?.book?.id) {
    cancelBookLoad();
    loadedBook = undefined;
    displayError = "";
    closeChapterMenu();
    readerBar?.querySelector('#epub-chapter-menu').replaceChildren();
  }
  reader = state ?? { book: null };
  refreshReader();
}

function applyReaderActivation(active, reveal = false) {
  if (!isReaderActive && active) {
    isTextHidden = !reveal;
    displayError = "";
    legacyLoadAttempted = false;
  }
  isReaderActive = active;
  refreshReader();
}

async function readReaderActivation() {
  const revision = activationRevision;
  const result = await sendReaderRequest({ action: "getReaderActivation" });
  if (revision === activationRevision) applyReaderActivation(result.active);
}

async function readReaderState() {
  const revision = readerRevision;
  const result = await chrome.storage.local.get(STORAGE_KEY_READER);
  if (revision === readerRevision) applyReaderState(result[STORAGE_KEY_READER]);
}

function startReader() {
  window.addEventListener('keydown', handleReaderKeydown);

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes[STORAGE_KEY_READER]) return;
    readerRevision++;
    applyReaderState(changes[STORAGE_KEY_READER].newValue);
  });

  chrome.runtime.onMessage.addListener(message => {
    if (message.action !== "readerActivationChanged") return;
    activationRevision++;
    applyReaderActivation(message.active, message.reveal);
  });

  window.addEventListener('load', () => {
    pageLoaded = true;
    scheduleBookLoad();
  }, { once: true });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      cancelBookLoad();
      closeChapterMenu();
      clearAutoHideTimer();
    } else {
      refreshReader();
      scheduleAutoHide();
    }
  });

  window.addEventListener('pagehide', event => {
    cancelBookLoad();
    if (!event.persisted) return;
    isTextHidden = true;
    clearAutoHideTimer();
    updateDisplay();
  });

  window.addEventListener('pageshow', (event) => {
    if (!event.persisted) return;
    isTextHidden = true;
    clearAutoHideTimer();
    updateDisplay();
    readReaderActivation().catch(console.error);
    readReaderState().catch(console.error);
  });

  readReaderActivation().catch(console.error);
  readReaderState().catch(console.error);
}

if (isReaderAllowedOn(location.href)) startReader();
