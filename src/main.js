'use strict';
const { app, BrowserWindow, Menu, ipcMain, dialog, shell, nativeTheme, clipboard, ClipboardItem, safeStorage, net } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { Library } = require('./storage');
const assistant = require('./assistant');

const isMac = process.platform === 'darwin';
const isLinux = process.platform === 'linux';
// What the system file browser is called, for "Show … in Finder" and friends.
const FILE_BROWSER = isMac ? 'Finder' : process.platform === 'win32' ? 'Explorer' : 'Files';
// Ctrl+Alt+T opens a terminal and Ctrl+Alt+arrows switch workspaces on most Linux desktops,
// so those three shortcuts differ off the Mac. The page shows whichever set is in use.
const KEYS = isMac
  ? { timer: 'Cmd+Alt+T', wider: 'Cmd+Alt+Left', narrower: 'Cmd+Alt+Right' }
  : { timer: 'Ctrl+T', wider: 'Ctrl+[', narrower: 'Ctrl+]' };
app.setName('Foolscap');

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
  });
}

/** @type {BrowserWindow | null} */
let win = null;
/** @type {Library} */
let lib;
let currentDocId = null;

const PAPER = { light: '#ffffff', sepia: '#f8f2e4', dark: '#191919' };

function libraryRoot() {
  return process.env.LONGHAND_HOME || path.join(app.getPath('userData'), 'Writing');
}

/* ---------- the Anthropic API key ----------
 * Kept encrypted with the system's key store (Electron safeStorage): the Keychain on a Mac,
 * GNOME Keyring or KWallet on Linux. If none is available the key lives in memory only and
 * is forgotten on quit.
 * The page can set or remove the key but can never read it back.
 */
let sessionKey = null;
const keyFile = () => path.join(libraryRoot(), 'anthropic-key.bin');

function canEncrypt() {
  if (!safeStorage.isEncryptionAvailable()) return false;
  // With no keyring running, Linux falls back to a fixed built-in password, which is no
  // protection at all. Treat that as "no key store" and keep the key in memory instead.
  if (isLinux && typeof safeStorage.getSelectedStorageBackend === 'function'
      && safeStorage.getSelectedStorageBackend() === 'basic_text') return false;
  return true;
}

function hasKey() {
  return !!sessionKey || fs.existsSync(keyFile());
}
function readKey() {
  if (sessionKey) return sessionKey;
  try {
    if (canEncrypt()) sessionKey = safeStorage.decryptString(fs.readFileSync(keyFile())) || null;
  } catch { sessionKey = null; }
  return sessionKey;
}
function writeKey(key) {
  key = String(key || '').trim();
  if (!key) {
    sessionKey = null;
    try { fs.unlinkSync(keyFile()); } catch { /* nothing stored */ }
    return { ok: true, remembered: false };
  }
  if (!/^sk-ant-[A-Za-z0-9_-]{16,}$/.test(key)) return { ok: false, message: 'That doesn\u2019t look like an Anthropic API key. They start with sk-ant-.' };
  sessionKey = key;
  let remembered = false;
  try {
    if (canEncrypt()) {
      fs.writeFileSync(keyFile(), safeStorage.encryptString(key), { mode: 0o600 });
      remembered = true;
    }
  } catch { remembered = false; }
  return { ok: true, remembered };
}

function resolvedTheme() {
  const t = lib.settings.theme;
  return t === 'auto' ? (nativeTheme.shouldUseDarkColors ? 'dark' : 'light') : t;
}

function info() {
  const root = lib.backupRoot();
  return {
    backupFolder: root.startsWith(os.homedir()) ? '~' + root.slice(os.homedir().length) : root,
    backupIsCustom: !!lib.settings.backupDir,
    backupFallback: lib.backupFallback,
    version: app.getVersion(),
    mac: isMac,
    keys: KEYS,
    fileBrowser: FILE_BROWSER,
    aiKey: hasKey(),
  };
}

function pushSettings() {
  buildMenu();
  if (win && !win.isDestroyed()) {
    win.webContents.send('settings', lib.settings, info());
    win.setBackgroundColor(PAPER[resolvedTheme()]);
    win.webContents.session.setSpellCheckerEnabled(lib.settings.spellcheck);
  }
}

function updateSettings(patch) {
  lib.setSettings(patch);
  pushSettings();
  return lib.settings;
}

function menuSend(action, arg) {
  if (win && !win.isDestroyed()) win.webContents.send('menu', action, arg);
}

/* ---------- window ---------- */

function createWindow() {
  const b = lib.settings.windowBounds || {};
  win = new BrowserWindow({
    width: b.width || 1080,
    height: b.height || 820,
    x: Number.isFinite(b.x) ? b.x : undefined,
    y: Number.isFinite(b.y) ? b.y : undefined,
    minWidth: 460,
    minHeight: 380,
    show: false,
    title: 'Foolscap',
    backgroundColor: PAPER[resolvedTheme()],
    titleBarStyle: isMac ? 'hiddenInset' : 'default',
    trafficLightPosition: { x: 20, y: 22 },
    ...(isMac ? {} : { icon: path.join(__dirname, 'icon.png') }),   // the Mac takes its icon from the app bundle
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: lib.settings.spellcheck,
      backgroundThrottling: false,   // the countdown keeps time when the window is in the background
    },
  });

  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.once('ready-to-show', () => win.show());
  win.on('focus', () => { if (!isMac) win.flashFrame(false); });

  // The editor is the only page this window ever shows.
  win.webContents.on('will-navigate', e => e.preventDefault());
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^(https?:|mailto:)/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  win.webContents.on('context-menu', (_e, params) => {
    const items = [];
    if (params.misspelledWord) {
      for (const s of params.dictionarySuggestions.slice(0, 6)) {
        items.push({ label: s, click: () => win.webContents.replaceMisspelling(s) });
      }
      if (!params.dictionarySuggestions.length) items.push({ label: 'No suggestions', enabled: false });
      items.push(
        { label: 'Learn spelling', click: () => win.webContents.session.addWordToSpellCheckerDictionary(params.misspelledWord) },
        { type: 'separator' },
      );
    }
    if (params.isEditable) {
      items.push({ role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'pasteAndMatchStyle' }, { type: 'separator' }, { role: 'selectAll' });
    } else if (params.selectionText) {
      items.push({ role: 'copy' });
    }
    if (items.length) Menu.buildFromTemplate(items).popup({ window: win });
  });

  let boundsTimer = null;
  const rememberBounds = () => {
    clearTimeout(boundsTimer);
    boundsTimer = setTimeout(() => {
      if (win && !win.isDestroyed() && !win.isFullScreen() && !win.isMinimized()) {
        lib.setSettings({ windowBounds: win.getBounds() });
      }
    }, 500);
  };
  win.on('enter-full-screen', () => menuSend('fullscreen', true));
  win.on('leave-full-screen', () => menuSend('fullscreen', false));
  win.on('resize', rememberBounds);
  win.on('move', rememberBounds);

  win.on('closed', () => {
    clearTimeout(boundsTimer);
    // The page saved itself on the way out; keep a version of where things were left.
    try { if (currentDocId) lib.snapshot(currentDocId); } catch { /* nothing more to do */ }
    win = null;
  });
}

/* ---------- menu ---------- */

function buildMenu() {
  const s = lib.settings;
  const toggle = (label, key, accelerator) => ({
    label, type: 'checkbox', checked: !!s[key], accelerator,
    click: item => updateSettings({ [key]: item.checked }),
  });
  const theme = (label, value) => ({
    label, type: 'radio', checked: s.theme === value, click: () => updateSettings({ theme: value }),
  });
  const send = (label, action, accelerator, arg) => ({ label, accelerator, click: () => menuSend(action, arg) });

  const template = [
    ...(isMac ? [{
      label: 'Foolscap',
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        send('Settings…', 'settings', 'Cmd+,'),
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    }] : []),
    {
      label: 'File',
      submenu: [
        send('New Draft', 'new', 'CmdOrCtrl+N'),
        send('Open Drafts…', 'drafts', 'CmdOrCtrl+O'),
        { type: 'separator' },
        send('Back Up Now', 'backup', 'CmdOrCtrl+S'),
        send('Version History…', 'history', 'CmdOrCtrl+Shift+H'),
        { type: 'separator' },
        {
          label: 'Export',
          submenu: [
            send('Markdown…', 'export', 'CmdOrCtrl+Shift+E', 'md'),
            send('Web Page (HTML)…', 'export', undefined, 'html'),
            send('Plain Text…', 'export', undefined, 'txt'),
            send('PDF…', 'export', 'CmdOrCtrl+P', 'pdf'),
          ],
        },
        { type: 'separator' },
        { label: `Show Backups in ${FILE_BROWSER}`, click: () => shell.openPath(lib.backupRoot()) },
        { label: `Show Drafts in ${FILE_BROWSER}`, click: () => shell.openPath(lib.draftsDir) },
        { label: 'Choose Backup Folder…', click: () => chooseBackupFolder() },
        { type: 'separator' },
        send('Delete Draft…', 'delete'),
        ...(isMac ? [] : [{ type: 'separator' }, { role: 'quit' }]),
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' }, { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'pasteAndMatchStyle' }, { role: 'delete' }, { role: 'selectAll' },
        { type: 'separator' },
        send('Copy Draft for Google Docs', 'copy-draft', 'CmdOrCtrl+Alt+C'),
        ...(isMac ? [{ type: 'separator' }, { label: 'Speech', submenu: [{ role: 'startSpeaking' }, { role: 'stopSpeaking' }] }] : []),
        ...(isMac ? [] : [{ type: 'separator' }, send('Settings…', 'settings', 'Ctrl+,')]),
      ],
    },
    {
      label: 'Format',
      submenu: [
        send('Bold', 'format', 'CmdOrCtrl+B', 'bold'),
        send('Italic', 'format', 'CmdOrCtrl+I', 'italic'),
        send('Link…', 'format', 'CmdOrCtrl+K', 'link'),
        { type: 'separator' },
        send('Heading', 'format', 'CmdOrCtrl+Alt+1', 'h2'),
        send('Subheading', 'format', 'CmdOrCtrl+Alt+2', 'h3'),
        send('Body Text', 'format', 'CmdOrCtrl+Alt+0', 'p'),
        send('Quote', 'format', 'CmdOrCtrl+Alt+5', 'blockquote'),
        { type: 'separator' },
        send('Bulleted List', 'format', 'CmdOrCtrl+Shift+8', 'ul'),
        send('Numbered List', 'format', 'CmdOrCtrl+Shift+7', 'ol'),
        send('Section Break', 'format', 'CmdOrCtrl+Shift+Enter', 'hr'),
      ],
    },
    {
      label: 'Write',
      submenu: [
        send('Suggest Next Line', 'suggest', 'CmdOrCtrl+J'),
        { type: 'separator' },
        send('Start or Pause Timer', 'timer', KEYS.timer),
        send('Reset Timer', 'timer-reset'),
        { type: 'separator' },
        toggle('Hemingway Mode (No Deleting)', 'hemingway', 'CmdOrCtrl+Shift+Backspace'),
      ],
    },
    {
      label: 'View',
      submenu: [
        toggle('Word Count', 'wordCount', 'CmdOrCtrl+Shift+C'),
        toggle('Focus Mode', 'focusMode', 'CmdOrCtrl+Shift+F'),
        toggle('Typewriter Scrolling', 'typewriter', 'CmdOrCtrl+Shift+T'),
        { type: 'separator' },
        { label: 'Theme', submenu: [theme('Match System', 'auto'), theme('Light', 'light'), theme('Sepia', 'sepia'), theme('Dark', 'dark')] },
        { type: 'separator' },
        { label: 'Bigger Text', accelerator: 'CmdOrCtrl+=', click: () => updateSettings({ fontSize: s.fontSize + 1 }) },
        { label: 'Smaller Text', accelerator: 'CmdOrCtrl+-', click: () => updateSettings({ fontSize: s.fontSize - 1 }) },
        { label: 'Default Text Size', accelerator: 'CmdOrCtrl+0', click: () => updateSettings({ fontSize: 21 }) },
        { type: 'separator' },
        { label: 'Wider Margins', accelerator: KEYS.wider, click: () => updateSettings({ lineWidth: s.lineWidth - 40 }) },
        { label: 'Narrower Margins', accelerator: KEYS.narrower, click: () => updateSettings({ lineWidth: s.lineWidth + 40 }) },
        { type: 'separator' },
        { role: 'togglefullscreen' },
        ...(process.env.LONGHAND_DEV ? [{ role: 'toggleDevTools' }] : []),
      ],
    },
    { role: 'windowMenu' },
    {
      role: 'help',
      submenu: [send('Shortcuts', 'help', 'CmdOrCtrl+/')],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

/* ---------- actions shared by menu and page ---------- */

async function chooseBackupFolder() {
  if (!win) return info();
  const r = await dialog.showOpenDialog(win, {
    title: 'Choose a folder for backups',
    message: 'Backups will be kept in a “Foolscap Backups” folder inside the one you pick.',
    buttonLabel: 'Use This Folder',
    properties: ['openDirectory', 'createDirectory'],
  });
  if (r.canceled || !r.filePaths[0]) return info();
  try {
    lib.setBackupDir(r.filePaths[0]);
  } catch (err) {
    dialog.showMessageBox(win, { type: 'warning', message: 'That folder can’t be used for backups.', detail: 'Foolscap couldn’t write to it. Your backups are staying where they were.' });
  }
  pushSettings();
  return info();
}

function saveDoc(input) {
  const meta = lib.saveDoc(input);
  if (meta) {
    currentDocId = input.id;
    if (!meta.unchanged) lib.maybeSnapshot(input.id, lib.settings.backupMinutes * 60 * 1000);
    if (lib.settings.lastDocId !== input.id) lib.setSettings({ lastDocId: input.id });
  }
  return { meta, backupFallback: lib.backupFallback };
}

/** Leaving a draft (for another one, or by quitting) is a natural moment to keep a version. */
function leaveCurrent() {
  try { if (currentDocId) lib.snapshot(currentDocId); } catch { /* best effort */ }
}

function safeFileName(title) {
  return String(title || 'Untitled').replace(/[\/\\:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Untitled';
}

/* ---------- IPC ---------- */

function registerIpc() {
  ipcMain.handle('boot', () => {
    let doc = lib.settings.lastDocId ? lib.readDoc(lib.settings.lastDocId) : null;
    const docs = lib.listDocs();
    if (!doc && docs.length) doc = lib.readDoc(docs[0].id);
    if (!doc) doc = lib.createDoc();
    currentDocId = doc.id;
    return { settings: lib.settings, info: info(), docs, doc };
  });

  ipcMain.handle('docs:list', () => lib.listDocs());
  ipcMain.handle('docs:open', (_e, id) => {
    const doc = lib.readDoc(id);
    if (!doc) return null;
    if (id !== currentDocId) leaveCurrent();
    currentDocId = id;
    lib.setSettings({ lastDocId: id });
    return doc;
  });
  ipcMain.handle('docs:new', () => {
    leaveCurrent();
    const doc = lib.createDoc();
    currentDocId = doc.id;
    return doc;
  });
  ipcMain.handle('docs:save', (_e, input) => saveDoc(input));
  ipcMain.on('docs:saveSync', (e, input) => {
    try { e.returnValue = saveDoc(input); } catch (err) { e.returnValue = { error: String(err && err.message || err) }; }
  });
  ipcMain.handle('docs:delete', (_e, id) => {
    const ok = lib.deleteDoc(id);
    if (id === currentDocId) currentDocId = null;
    if (lib.settings.lastDocId === id) lib.setSettings({ lastDocId: null });
    return ok;
  });
  ipcMain.handle('docs:deleted', () => lib.listDeleted());
  ipcMain.handle('docs:restoreDeleted', (_e, id) => lib.restoreDeleted(id));

  ipcMain.handle('versions:list', (_e, id) => lib.listSnapshots(id));
  ipcMain.handle('versions:read', (_e, id, name) => lib.readSnapshot(id, name));
  ipcMain.handle('versions:restore', (_e, id, name) => lib.restoreSnapshot(id, name));
  ipcMain.handle('versions:now', (_e, id) => ({ made: !!lib.snapshot(id), backupFallback: lib.backupFallback }));

  ipcMain.handle('settings:set', (_e, patch) => {
    // The page may not repoint backups by itself; that goes through the folder picker.
    const { backupDir, windowBounds, ...rest } = patch || {};
    return updateSettings(rest);
  });
  ipcMain.handle('backups:choose', () => chooseBackupFolder());
  ipcMain.handle('backups:reset', () => { lib.setBackupDir(null); pushSettings(); return info(); });

  ipcMain.handle('reveal', (_e, which) => shell.openPath(which === 'drafts' ? lib.draftsDir : lib.backupRoot()));

  ipcMain.handle('openExternal', (_e, url) => {
    if (typeof url === 'string' && /^(https?:|mailto:)/i.test(url)) return shell.openExternal(url);
  });

  ipcMain.handle('clipboard:write', async (_e, data) => {
    // Formatted and plain versions go on the clipboard together; the receiving app picks the one it understands.
    const html = String(data && data.html || '');
    const text = String(data && data.text || '');
    if (typeof ClipboardItem === 'function') {
      // Electron 44 and later
      await clipboard.write([new ClipboardItem({ 'text/html': html, 'text/plain': text })]);
    } else {
      // Electron 43 and earlier (the build for macOS 12)
      clipboard.write({ html, text });
    }
    return true;
  });

  ipcMain.handle('timer:done', () => {
    if (!win || win.isDestroyed() || win.isFocused()) return;
    if (isMac && app.dock) app.dock.bounce('informational');
    else win.flashFrame(true);   // Linux and Windows: highlight the window in the taskbar
  });

  ipcMain.handle('ai:setKey', (_e, key) => {
    const r = writeKey(key);
    pushSettings();
    return { ...r, info: info() };
  });
  ipcMain.handle('ai:suggest', (_e, input) => {
    const { title, before, after, avoid } = input || {};
    return assistant.suggest(
      { model: lib.settings.aiModel, title, before, after, avoid },
      {
        fetch: (url, init) => net.fetch(url, init),
        apiKey: readKey(),
        // Tests point this at a local stand-in; the shipped app always talks to Anthropic.
        url: (!app.isPackaged && process.env.LONGHAND_AI_URL) || undefined,
      },
    );
  });

  ipcMain.handle('export', async (_e, { format, title, content }) => {
    const ext = { md: 'md', html: 'html', txt: 'txt', pdf: 'pdf' }[format];
    if (!ext || !win) return { ok: false };
    const names = { md: 'Markdown', html: 'Web Page', txt: 'Plain Text', pdf: 'PDF' };
    const r = await dialog.showSaveDialog(win, {
      title: 'Export',
      defaultPath: path.join(app.getPath('documents'), `${safeFileName(title)}.${ext}`),
      filters: [{ name: names[format], extensions: [ext] }],
    });
    if (r.canceled || !r.filePath) return { ok: false, canceled: true };
    try {
      if (format === 'pdf') {
        const data = await win.webContents.printToPDF({
          printBackground: false,
          pageSize: 'Letter',
          margins: { top: 1, bottom: 1, left: 1, right: 1 },
        });
        fs.writeFileSync(r.filePath, data);
      } else {
        fs.writeFileSync(r.filePath, String(content), 'utf8');
      }
      return { ok: true, file: path.basename(r.filePath) };
    } catch (err) {
      return { ok: false, error: String(err && err.message || err) };
    }
  });
}

/* ---------- lifecycle ---------- */

app.whenReady().then(() => {
  lib = new Library(libraryRoot());
  try { lib.purgeDeleted(); } catch { /* not critical */ }
  app.setAboutPanelOptions({
    applicationName: 'Foolscap',
    applicationVersion: app.getVersion(),
    credits: 'A quiet place to write.',
    copyright: '',
  });
  registerIpc();
  buildMenu();
  createWindow();
  nativeTheme.on('updated', () => { if (lib.settings.theme === 'auto') pushSettings(); });
  app.on('activate', () => { if (!win) createWindow(); });
});

// One window, one job: closing it quits, like a notebook being shut.
app.on('window-all-closed', () => app.quit());
