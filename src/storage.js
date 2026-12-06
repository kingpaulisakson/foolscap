'use strict';
/*
 * Foolscap storage — plain Node, no Electron.
 *
 * Layout under the library root:
 *   Drafts/<id>.html                      one readable HTML file per draft
 *   Backups/<id>/<stamp> (N words) t.html timestamped copies ("versions")
 *   Deleted/<id>.html                     drafts removed in the last 30 days
 *   settings.json
 *
 * Every write goes to a temp file first and is renamed into place, so a crash
 * or power cut can never leave a half-written draft behind.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DAY = 24 * 60 * 60 * 1000;
const BACKUP_SUBFOLDER = 'Foolscap Backups';

const DEFAULT_SETTINGS = Object.freeze({
  theme: 'auto',            // auto | light | sepia | dark
  font: 'serif',            // serif | sans | mono
  fontSize: 21,             // px
  lineWidth: 700,           // px — the text column; margins are what's left
  lineSpacing: 'regular',   // compact | regular | relaxed
  wordCount: true,
  countMode: 'words',       // words | characters | time
  focusMode: false,
  typewriter: false,
  spellcheck: true,
  smartPunctuation: true,
  hemingway: false,         // no deleting: the only way is forward
  timerMinutes: 25,
  timerChime: true,
  aiModel: 'claude-haiku-5-5',
  backupMinutes: 5,
  backupDir: null,          // custom folder chosen by the user, or null
  lastDocId: null,
  windowBounds: null,
});

const AI_MODELS = ['claude-haiku-5-5', 'claude-sonnet-5-5'];

const SETTING_RULES = {
  theme: v => ['auto', 'light', 'sepia', 'dark'].includes(v) ? v : undefined,
  font: v => ['serif', 'sans', 'mono'].includes(v) ? v : undefined,
  fontSize: v => clampNum(v, 14, 32),
  lineWidth: v => clampNum(v, 420, 1200),
  lineSpacing: v => ['compact', 'regular', 'relaxed'].includes(v) ? v : undefined,
  wordCount: bool, focusMode: bool, typewriter: bool, spellcheck: bool, smartPunctuation: bool,
  hemingway: bool, timerChime: bool,
  timerMinutes: v => clampNum(v, 1, 180),
  aiModel: v => AI_MODELS.includes(v) ? v : undefined,
  countMode: v => ['words', 'characters', 'time'].includes(v) ? v : undefined,
  backupMinutes: v => [2, 5, 10, 30].includes(Number(v)) ? Number(v) : undefined,
  backupDir: v => (v === null || (typeof v === 'string' && path.isAbsolute(v))) ? v : undefined,
  lastDocId: v => (v === null || validId(v)) ? v : undefined,
  windowBounds: v => (v === null || (v && typeof v === 'object')) ? v : undefined,
};

function bool(v) { return typeof v === 'boolean' ? v : undefined; }
function clampNum(v, lo, hi) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : undefined;
}
function validId(id) { return typeof id === 'string' && /^[a-z0-9-]{6,40}$/.test(id); }
function validName(name) {
  return typeof name === 'string' && name.endsWith('.html') && path.basename(name) === name && !name.startsWith('.');
}

const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const unesc = s => String(s).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');

/** Rough plain text of a body fragment — for snippets and safety checks only. */
function textOf(html) {
  return String(html || '')
    .replace(/<(br|\/p|\/h[1-6]|\/li|\/blockquote|\/pre|hr)\b[^>]*>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ').trim();
}

const BODY_OPEN = '<!--longhand:body-->';
const BODY_CLOSE = '<!--/longhand:body-->';

/** A draft on disk is an ordinary web page: it opens in any browser, with or without Foolscap. */
function render(doc) {
  const title = doc.title || '';
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${esc(title || 'Untitled')}</title>
<meta name="longhand:id" content="${esc(doc.id)}">
<meta name="longhand:created" content="${esc(new Date(doc.created).toISOString())}">
<meta name="longhand:updated" content="${esc(new Date(doc.updated).toISOString())}">
<meta name="longhand:words" content="${Number(doc.words) || 0}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
body{max-width:680px;margin:4rem auto;padding:0 1.5rem;font:20px/1.6 Charter,"Iowan Old Style",Georgia,serif;color:#242424;background:#fff}
h1{font-size:2.1em;line-height:1.2;font-weight:400;margin:0 0 1em}
h2,h3{font-family:-apple-system,"Helvetica Neue",Arial,sans-serif;line-height:1.25;margin:1.8em 0 .3em}
blockquote{margin:1.4em 0;padding-left:1.1em;border-left:3px solid #242424;font-style:italic}
hr{border:0;text-align:center;margin:2em 0}hr::before{content:"\\00b7\\2003\\00b7\\2003\\00b7";font-size:1.4em}
a{color:inherit}
</style>
</head>
<body>
<h1 data-longhand="title">${esc(title)}</h1>
${BODY_OPEN}
${doc.html || ''}
${BODY_CLOSE}
</body>
</html>
`;
}

function parse(raw) {
  if (typeof raw !== 'string') return null;
  const meta = name => {
    const m = raw.match(new RegExp(`<meta name="longhand:${name}" content="([^"]*)">`));
    return m ? unesc(m[1]) : null;
  };
  const id = meta('id');
  const start = raw.indexOf(BODY_OPEN);
  const end = raw.lastIndexOf(BODY_CLOSE);
  if (!id || start < 0 || end < start) return null;
  const t = raw.match(/<h1 data-longhand="title">([\s\S]*?)<\/h1>/);
  const created = Date.parse(meta('created') || '') || Date.now();
  const updated = Date.parse(meta('updated') || '') || created;
  return {
    id,
    title: t ? unesc(t[1]) : '',
    html: raw.slice(start + BODY_OPEN.length, end).replace(/^\n/, '').replace(/\n$/, ''),
    words: Number(meta('words')) || 0,
    created, updated,
  };
}

function atomicWrite(file, data) {
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  const fd = fs.openSync(tmp, 'w');
  try {
    fs.writeFileSync(fd, data);
    try { fs.fsyncSync(fd); } catch { /* some filesystems don't support fsync */ }
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, file);
}

const pad = n => String(n).padStart(2, '0');
function stamp(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}.${pad(d.getMinutes())}.${pad(d.getSeconds())}`;
}
function unstamp(name) {
  const m = name.match(/^(\d{4})-(\d{2})-(\d{2}) (\d{2})\.(\d{2})\.(\d{2})/);
  return m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime() : null;
}
function slug(title) {
  return String(title || 'Untitled').replace(/[\/\\:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60) || 'Untitled';
}
const sig = doc => crypto.createHash('sha1').update(`${doc.title}\n${doc.html}`).digest('hex');
const metaOf = doc => ({
  id: doc.id, title: doc.title, words: doc.words, created: doc.created, updated: doc.updated,
  snippet: textOf(doc.html).slice(0, 160),
});

class Library {
  /**
   * @param {string} root  folder that holds everything
   * @param {{now?: () => number}} [opts]  clock override for tests
   */
  constructor(root, opts = {}) {
    this.root = root;
    this.now = opts.now || (() => Date.now());
    this.draftsDir = path.join(root, 'Drafts');
    this.deletedDir = path.join(root, 'Deleted');
    this.defaultBackupDir = path.join(root, 'Backups');
    this.settingsFile = path.join(root, 'settings.json');
    this.backupFallback = false;
    for (const d of [this.draftsDir, this.deletedDir, this.defaultBackupDir]) fs.mkdirSync(d, { recursive: true });
    this.settings = this._loadSettings();
  }

  /* ---------- settings ---------- */

  _loadSettings() {
    let stored = {};
    try { stored = JSON.parse(fs.readFileSync(this.settingsFile, 'utf8')); } catch { /* first run or unreadable */ }
    const out = { ...DEFAULT_SETTINGS };
    for (const key of Object.keys(DEFAULT_SETTINGS)) {
      if (key in stored) {
        const v = SETTING_RULES[key](stored[key]);
        if (v !== undefined) out[key] = v;
      }
    }
    return out;
  }

  setSettings(patch) {
    for (const [key, value] of Object.entries(patch || {})) {
      if (!(key in SETTING_RULES)) continue;
      const v = SETTING_RULES[key](value);
      if (v !== undefined) this.settings[key] = v;
    }
    atomicWrite(this.settingsFile, JSON.stringify(this.settings, null, 2));
    return this.settings;
  }

  /* ---------- drafts ---------- */

  _docPath(id) {
    if (!validId(id)) throw new Error('Invalid draft id');
    return path.join(this.draftsDir, `${id}.html`);
  }

  newId() {
    const d = new Date(this.now());
    return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${crypto.randomBytes(4).toString('hex')}`;
  }

  /** A fresh draft exists only in memory until something is typed into it. */
  createDoc() {
    const t = this.now();
    return { id: this.newId(), title: '', html: '', words: 0, created: t, updated: t };
  }

  readDoc(id) {
    try { return parse(fs.readFileSync(this._docPath(id), 'utf8')); } catch { return null; }
  }

  listDocs() {
    const out = [];
    for (const name of safeReaddir(this.draftsDir)) {
      if (!name.endsWith('.html')) continue;
      try {
        const doc = parse(fs.readFileSync(path.join(this.draftsDir, name), 'utf8'));
        if (doc && validId(doc.id)) out.push(metaOf(doc));
      } catch { /* skip unreadable file */ }
    }
    return out.sort((a, b) => b.updated - a.updated);
  }

  /**
   * Save a draft. Returns its metadata, or null when there is nothing to save
   * (a brand-new draft that is still empty).
   */
  saveDoc(input) {
    const file = this._docPath(input.id);
    const title = String(input.title || '').replace(/\s+/g, ' ').trim().slice(0, 300);
    const html = String(input.html || '');
    const existing = this.readDoc(input.id);
    const empty = !title && !textOf(html) && !/<hr\b/i.test(html);
    if (!existing && empty) return null;
    if (existing && existing.title === title && existing.html === html) return { ...metaOf(existing), unchanged: true };

    // Safety net: if most of the text is about to vanish in one save (a slip of
    // select-all + delete, say), keep a version of what was there first.
    if (existing) {
      const before = textOf(existing.html).length;
      const after = textOf(html).length;
      if (before >= 400 && after < before * 0.5) this.snapshot(input.id);
    }

    const t = this.now();
    const doc = {
      id: input.id, title, html,
      words: Math.max(0, Number(input.words) | 0),
      created: existing ? existing.created : (Number(input.created) || t),
      updated: t,
    };
    atomicWrite(file, render(doc));
    return metaOf(doc);
  }

  deleteDoc(id) {
    const file = this._docPath(id);
    if (!fs.existsSync(file)) return false;
    this.snapshot(id);
    const dest = path.join(this.deletedDir, `${id}.html`);
    fs.renameSync(file, dest);
    const t = new Date(this.now());
    try { fs.utimesSync(dest, t, t); } catch { /* cosmetic */ }
    return true;
  }

  listDeleted() {
    const out = [];
    for (const name of safeReaddir(this.deletedDir)) {
      if (!name.endsWith('.html')) continue;
      const file = path.join(this.deletedDir, name);
      try {
        const doc = parse(fs.readFileSync(file, 'utf8'));
        if (doc && validId(doc.id)) out.push({ ...metaOf(doc), deletedAt: fs.statSync(file).mtimeMs });
      } catch { /* skip */ }
    }
    return out.sort((a, b) => b.deletedAt - a.deletedAt);
  }

  restoreDeleted(id) {
    const src = path.join(this.deletedDir, `${path.basename(this._docPath(id))}`);
    if (!fs.existsSync(src)) return null;
    fs.renameSync(src, this._docPath(id));
    return this.readDoc(id);
  }

  /** Drafts deleted more than 30 days ago are removed for good (their backups stay). */
  purgeDeleted(maxAge = 30 * DAY) {
    const cutoff = this.now() - maxAge;
    for (const name of safeReaddir(this.deletedDir)) {
      const file = path.join(this.deletedDir, name);
      try { if (fs.statSync(file).mtimeMs < cutoff) fs.unlinkSync(file); } catch { /* skip */ }
    }
  }

  /* ---------- backups ---------- */

  /** Folder backups are written to. Falls back to the built-in one if the chosen folder is unreachable. */
  backupRoot() {
    const custom = this.settings.backupDir;
    if (custom) {
      const dir = path.join(custom, BACKUP_SUBFOLDER);
      try {
        // The chosen folder itself must still be there (an unplugged drive is not recreated).
        if (!fs.statSync(custom).isDirectory()) throw new Error('not a folder');
        if (!fs.existsSync(dir)) fs.mkdirSync(dir);
        fs.accessSync(dir, fs.constants.W_OK);
        this.backupFallback = false;
        return dir;
      } catch {
        this.backupFallback = true;
      }
    } else {
      this.backupFallback = false;
    }
    return this.defaultBackupDir;
  }

  /** Point backups at a folder the user picked (or back to the default with null). Existing versions are copied over. */
  setBackupDir(dir) {
    const from = this.backupRoot();
    if (dir) {
      const dest = path.join(dir, BACKUP_SUBFOLDER);
      fs.mkdirSync(dest, { recursive: true });
      fs.accessSync(dest, fs.constants.W_OK);
      if (path.resolve(from) !== path.resolve(dest)) copyTree(from, dest);
    } else if (path.resolve(from) !== path.resolve(this.defaultBackupDir)) {
      copyTree(from, this.defaultBackupDir);
    }
    this.setSettings({ backupDir: dir || null });
    return this.backupRoot();
  }

  _snapDir(id) {
    if (!validId(id)) throw new Error('Invalid draft id');
    return path.join(this.backupRoot(), id);
  }

  listSnapshots(id) {
    const dir = this._snapDir(id);
    const out = [];
    for (const name of safeReaddir(dir)) {
      if (!validName(name)) continue;
      const time = unstamp(name);
      if (time === null) continue;
      const w = name.match(/\((\d+) words?\)/);
      const t = name.match(/\(\d+ words?\) (.*)\.html$/);
      out.push({ name, time, words: w ? Number(w[1]) : 0, title: t ? t[1] : '' });
    }
    return out.sort((a, b) => b.time - a.time || (a.name < b.name ? 1 : -1));
  }

  readSnapshot(id, name) {
    if (!validName(name)) return null;
    try { return parse(fs.readFileSync(path.join(this._snapDir(id), name), 'utf8')); } catch { return null; }
  }

  /** Copy the draft as it is on disk into the backups folder — unless that exact text is already the newest backup. */
  snapshot(id) {
    const doc = this.readDoc(id);
    if (!doc) return null;
    if (!doc.title && !textOf(doc.html)) return null;
    const dir = this._snapDir(id);
    const latest = this.listSnapshots(id)[0];
    if (latest) {
      const prev = this.readSnapshot(id, latest.name);
      if (prev && sig(prev) === sig(doc)) return null;
    }
    fs.mkdirSync(dir, { recursive: true });
    const t = this.now();
    const base = `${stamp(t)} (${doc.words} ${doc.words === 1 ? 'word' : 'words'}) ${slug(doc.title)}`;
    let name = `${base}.html`;
    for (let n = 2; fs.existsSync(path.join(dir, name)); n++) name = `${base} ${n}.html`;
    atomicWrite(path.join(dir, name), render(doc));
    this.prune(id);
    return { name, time: t, words: doc.words, title: slug(doc.title) };
  }

  /** Snapshot only if `minInterval` ms have passed since the last one (or since the draft was started). */
  maybeSnapshot(id, minInterval) {
    const latest = this.listSnapshots(id)[0];
    let since = latest ? latest.time : null;
    if (since === null) {
      const doc = this.readDoc(id);
      if (!doc) return null;
      since = doc.created;
    }
    return this.now() - since >= minInterval ? this.snapshot(id) : null;
  }

  /** Put an old version back. The current text is backed up first, so restoring is itself undoable. */
  restoreSnapshot(id, name) {
    const snap = this.readSnapshot(id, name);
    if (!snap) return null;
    this.snapshot(id);
    const existing = this.readDoc(id);
    const t = this.now();
    const doc = { id, title: snap.title, html: snap.html, words: snap.words, created: existing ? existing.created : snap.created, updated: t };
    atomicWrite(this._docPath(id), render(doc));
    return doc;
  }

  /** Keep every version from the last 24 hours; before that, the last version of each day. */
  prune(id) {
    const snaps = this.listSnapshots(id);
    const cutoff = this.now() - DAY;
    const seenDays = new Set();
    const dir = this._snapDir(id);
    let removed = 0;
    for (const s of snaps) {
      if (s.time >= cutoff) continue;
      const day = stamp(s.time).slice(0, 10);
      if (seenDays.has(day)) {
        try { fs.unlinkSync(path.join(dir, s.name)); removed++; } catch { /* leave it */ }
      } else {
        seenDays.add(day);
      }
    }
    return removed;
  }
}

function safeReaddir(dir) {
  try { return fs.readdirSync(dir); } catch { return []; }
}

function copyTree(from, to) {
  for (const name of safeReaddir(from)) {
    const src = path.join(from, name);
    const dst = path.join(to, name);
    let st;
    try { st = fs.statSync(src); } catch { continue; }
    if (st.isDirectory()) {
      fs.mkdirSync(dst, { recursive: true });
      copyTree(src, dst);
    } else if (st.isFile() && !fs.existsSync(dst)) {
      try { fs.copyFileSync(src, dst); } catch { /* skip unreadable */ }
    }
  }
}

module.exports = { Library, DEFAULT_SETTINGS, AI_MODELS, render, parse, textOf, stamp, unstamp, validId, BACKUP_SUBFOLDER };
