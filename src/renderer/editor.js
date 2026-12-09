'use strict';
(() => {
  const api = window.longhand;
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
  const html = document.documentElement;

  const el = {
    scroller: $('#scroller'), page: $('#page'), title: $('#title'), body: $('#body'),
    count: $('#count'), saveState: $('#save-state'), mode: $('#mode'), timerChip: $('#timer-chip'),
    format: $('#format'), linkInput: $('#link-input'),
    plus: $('#plus'), insert: $('#insert'),
    scrim: $('#scrim'), drafts: $('#drafts'), draftList: $('#draft-list'), draftSearch: $('#draft-search'),
    history: $('#history'), historyList: $('#history-list'), historyNote: $('#history-note'),
    settings: $('#settings'), exportMenu: $('#export-menu'),
    versionView: $('#version-view'), help: $('#help'), toast: $('#toast'),
  };

  const state = {
    settings: null,
    info: {},
    doc: null,            // { id, created }
    dirty: false,
    words: 0,
    showingDeleted: false,
    confirmDelete: null,
    version: null,        // version being previewed
    warnedFallback: false,
    ghost: null,          // a suggested next line waiting for Tab or Esc
  };

  const LEADING = { compact: 1.42, regular: 1.58, relaxed: 1.78 };
  const MIN_WIDTH = 460, MAX_WIDTH = 1100;

  /* ================= cleaning up HTML ================= */

  const BLOCKS = new Set(['P', 'H2', 'H3', 'BLOCKQUOTE', 'UL', 'OL', 'LI', 'HR']);
  const INLINES = new Set(['STRONG', 'B', 'EM', 'I', 'U', 'S', 'A', 'CODE', 'BR']);
  const DROP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'IFRAME', 'OBJECT', 'EMBED', 'SVG', 'MATH', 'HEAD', 'META', 'LINK', 'TITLE',
    'TEMPLATE', 'IMG', 'PICTURE', 'FIGURE', 'VIDEO', 'AUDIO', 'CANVAS', 'BUTTON', 'INPUT', 'SELECT', 'TEXTAREA', 'FORM']);
  const RENAME = { H1: 'H2', H4: 'H3', H5: 'H3', H6: 'H3', DIV: 'P', PRE: 'P', DEL: 'S', STRIKE: 'S' };
  const SAFE_URL = /^(https?:|mailto:)/i;

  /** Copy `src`'s content into `dest`, keeping only the handful of tags Longhand uses. */
  function sanitizeInto(src, dest) {
    for (const node of src.childNodes) {
      if (node.nodeType === Node.TEXT_NODE) {
        dest.append(node.textContent);
        continue;
      }
      if (node.nodeType !== Node.ELEMENT_NODE || DROP.has(node.tagName)) continue;
      let tag = RENAME[node.tagName] || node.tagName;
      const style = node.getAttribute('style') || '';
      // Google Docs wraps everything in <b style="font-weight:normal">; Word and Pages use styled spans.
      if (tag === 'B' && /font-weight:\s*(normal|400)/i.test(style)) tag = 'SPAN';
      if (tag === 'SPAN') {
        const bold = /font-weight:\s*(bold|[6-9]00)/i.test(style);
        const italic = /font-style:\s*italic/i.test(style);
        let target = dest;
        if (bold) { const s = document.createElement('strong'); target.append(s); target = s; }
        if (italic) { const e = document.createElement('em'); target.append(e); target = e; }
        sanitizeInto(node, target);
        continue;
      }
      if (tag === 'A') {
        const href = (node.getAttribute('href') || '').trim();
        if (!SAFE_URL.test(href)) { sanitizeInto(node, dest); continue; }
        const a = document.createElement('a');
        a.setAttribute('href', href);
        sanitizeInto(node, a);
        dest.append(a);
        continue;
      }
      if (BLOCKS.has(tag) || INLINES.has(tag)) {
        const out = document.createElement(tag.toLowerCase());
        if (tag !== 'HR' && tag !== 'BR') sanitizeInto(node, out);
        dest.append(out);
      } else {
        sanitizeInto(node, dest);   // unknown wrapper: keep what's inside
      }
    }
  }

  const isBlockEl = n => n.nodeType === Node.ELEMENT_NODE && BLOCKS.has(n.tagName);

  /** Make `container` a flat run of blocks: no blocks inside paragraphs, no loose text at the top level. */
  function normalizeBlocks(container) {
    for (let pass = 0; pass < 12; pass++) {
      let changed = false;
      for (const b of [...container.children]) {
        if (!['P', 'H2', 'H3', 'BLOCKQUOTE'].includes(b.tagName)) continue;
        if (![...b.children].some(isBlockEl)) continue;
        if (b.tagName === 'BLOCKQUOTE') {
          // <blockquote><p>…</p><p>…</p></blockquote> → one quote per paragraph
          const parts = [];
          let loose = null;
          for (const c of [...b.childNodes]) {
            if (isBlockEl(c) && !['UL', 'OL', 'LI', 'HR'].includes(c.tagName)) {
              const q = document.createElement('blockquote');
              q.append(...c.childNodes);
              parts.push(q); loose = null;
            } else if (isBlockEl(c)) {
              parts.push(c); loose = null;
            } else {
              if (c.nodeType === Node.TEXT_NODE && !c.textContent.trim() && !loose) continue;
              if (!loose) { loose = document.createElement('blockquote'); parts.push(loose); }
              loose.append(c);
            }
          }
          b.replaceWith(...parts);
        } else {
          b.replaceWith(...b.childNodes);
        }
        changed = true;
      }
      if (!changed) break;
    }
    let run = null;
    for (const node of [...container.childNodes]) {
      if (isBlockEl(node)) {
        run = null;
        if (node.tagName === 'LI') { const ul = document.createElement('ul'); node.before(ul); ul.append(node); }
        continue;
      }
      if (node.nodeType === Node.TEXT_NODE && !node.textContent.trim() && !run) { node.remove(); continue; }
      if (node.nodeType !== Node.TEXT_NODE && node.nodeType !== Node.ELEMENT_NODE) { node.remove(); continue; }
      if (!run) { run = document.createElement('p'); node.before(run); }
      run.append(node);
    }
    for (const li of $$('li', container)) {
      for (const inner of $$('p, h2, h3, blockquote', li)) inner.replaceWith(...inner.childNodes);
    }
    return container;
  }

  function parseHTML(str) {
    return new DOMParser().parseFromString(String(str || ''), 'text/html').body;
  }

  function cleanTree(source) {
    const out = document.createElement('div');
    sanitizeInto(source, out);
    return normalizeBlocks(out);
  }

  /** The story as it is saved: clean, one block per line. */
  function serialize() {
    const blocks = [...cleanTree(el.body).children];
    if (blocks.length === 1 && blocks[0].tagName === 'P' && !blocks[0].textContent.trim()) return '';
    return blocks.map(b => b.outerHTML).join('\n');
  }

  /* ================= counting ================= */

  const CJK = /[぀-ヿ㐀-䶿一-鿿가-힯]/g;
  function countWords(text) {
    let n = 0;
    for (const token of text.match(/\S+/g) || []) {
      const cjk = token.match(CJK);
      if (cjk) n += cjk.length;
      else if (/[\p{L}\p{N}]/u.test(token)) n += 1;
    }
    return n;
  }
  const plural = (n, word) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;

  function describeCount(text, mode) {
    if (mode === 'characters') return plural([...text.replace(/\n/g, '')].length, 'character');
    const words = countWords(text);
    if (mode === 'time') return words ? `${Math.max(1, Math.round(words / 250))} min read` : '0 min read';
    return plural(words, 'word');
  }

  function updateCount() {
    const text = el.body.innerText || '';
    state.words = countWords(text);
    if (!state.settings || !state.settings.wordCount) { el.count.hidden = true; return; }
    el.count.hidden = false;
    const mode = state.settings.countMode;
    const sel = getSelection();
    let label = describeCount(text, mode);
    if (mode !== 'time' && sel.rangeCount && !sel.isCollapsed && el.body.contains(sel.getRangeAt(0).commonAncestorContainer)) {
      const picked = sel.toString();
      if (picked.trim()) {
        const part = mode === 'characters' ? [...picked.replace(/\n/g, '')].length : countWords(picked);
        label = `${part.toLocaleString()} of ${label}`;
      }
    }
    el.count.textContent = label;
  }

  /* ================= saving ================= */

  let saveTimer = null;
  let chain = Promise.resolve();

  const getTitle = () => el.title.textContent.replace(/\s+/g, ' ').trim();
  const isBlank = () => !getTitle() && !el.body.textContent.trim() && !$('hr', el.body);

  function payload() {
    return { id: state.doc.id, created: state.doc.created, title: getTitle(), html: serialize(), words: countWords(el.body.innerText || '') };
  }

  function setSaveState(s) {
    el.saveState.dataset.state = s;
    el.saveState.textContent = { saved: 'Saved', saving: 'Saving…', error: 'Not saved yet — retrying' }[s];
  }

  function markDirty() {
    state.dirty = true;
    setSaveState('saving');
    clearTimeout(saveTimer);
    saveTimer = setTimeout(save, 700);
  }

  async function doSave() {
    if (!state.dirty || !state.doc) return;
    state.dirty = false;
    try {
      const r = await api.saveDoc(payload());
      if (r && r.backupFallback && !state.warnedFallback) {
        state.warnedFallback = true;
        toast('Your backup folder isn’t reachable — backing up on this computer for now.', 5000);
      }
      if (!state.dirty) setSaveState('saved');
    } catch {
      state.dirty = true;
      setSaveState('error');
      clearTimeout(saveTimer);
      saveTimer = setTimeout(save, 3000);
    }
  }

  /** Save now. Resolves once everything typed so far is on disk. */
  function save() {
    clearTimeout(saveTimer);
    chain = chain.then(doSave);
    return chain;
  }

  window.addEventListener('beforeunload', () => {
    if (state.dirty && state.doc) {
      try { api.saveDocSync(payload()); state.dirty = false; } catch { /* window is going away */ }
    }
  });
  window.addEventListener('blur', () => { if (state.dirty) save(); });

  /* ================= caret and blocks ================= */

  function bodyRange() {
    const s = getSelection();
    if (!s.rangeCount) return null;
    const r = s.getRangeAt(0);
    return el.body.contains(r.commonAncestorContainer) ? r : null;
  }

  function topBlock(node) {
    while (node && node.parentNode !== el.body) node = node.parentNode;
    return node && node.nodeType === Node.ELEMENT_NODE ? node : null;
  }

  function currentBlock() {
    const s = getSelection();
    if (!s.rangeCount) return null;
    let n = s.anchorNode;
    if (n === el.body) n = el.body.childNodes[Math.min(s.anchorOffset, el.body.childNodes.length - 1)];
    if (!n || !el.body.contains(n)) return null;
    return topBlock(n);
  }

  function placeCaret(node, atEnd) {
    const r = document.createRange();
    r.selectNodeContents(node);
    r.collapse(!atEnd);
    const s = getSelection();
    s.removeAllRanges();
    s.addRange(r);
  }

  /**
   * Give the keyboard back to the story, with the caret where it last was.
   * (Typing in any other field — a link, the timer, a search — makes the browser forget.)
   */
  let lastBodySelection = null;
  function focusBody() {
    const saved = lastBodySelection;
    el.body.focus({ preventScroll: true });
    if (saved) restoreSelection(saved, null);
  }

  function textBeforeCaret(block) {
    const s = getSelection();
    if (!s.rangeCount) return '';
    const r = document.createRange();
    r.selectNodeContents(block);
    r.setEnd(s.anchorNode, s.anchorOffset);
    return r.toString();
  }

  function caretAtStart(block) {
    const s = getSelection();
    return s.isCollapsed && textBeforeCaret(block) === '';
  }

  /**
   * Remember where the selection is as plain (node, offset) pairs. A Range object
   * can't be used for this: it is rewritten the moment its nodes are moved.
   */
  function rememberSelection() {
    const s = getSelection();
    if (!s.rangeCount) return null;
    const r = s.getRangeAt(0);
    return { sc: r.startContainer, so: r.startOffset, ec: r.endContainer, eo: r.endOffset };
  }

  /** Put a remembered selection back; `swap` maps a replaced element to its replacement. */
  function restoreSelection(saved, fallback, swap) {
    const fix = n => (swap && swap.get(n)) || n;
    try {
      if (saved) {
        const sc = fix(saved.sc), ec = fix(saved.ec);
        if (el.body.contains(sc) && el.body.contains(ec)) {
          const len = n => n.nodeType === Node.TEXT_NODE ? n.length : n.childNodes.length;
          const r = document.createRange();
          r.setStart(sc, Math.min(saved.so, len(sc)));
          r.setEnd(ec, Math.min(saved.eo, len(ec)));
          const s = getSelection();
          s.removeAllRanges(); s.addRange(r);
          return;
        }
      }
    } catch { /* fall through */ }
    if (fallback) caretInto(fallback);
  }

  /** Put the caret in `node`: at the end of its text, or at the start if it is an empty line. */
  function caretInto(node) { placeCaret(node, !!node.textContent); }

  const lineBreak = () => document.createElement('br');

  /** Swap one top-level block for another tag, keeping its contents. Selection is the caller's job. */
  function retag(block, tag, swap) {
    if (block.tagName.toLowerCase() === tag) return block;
    const next = document.createElement(tag);
    next.append(...block.childNodes);
    if (!next.firstChild) next.append(lineBreak());
    block.replaceWith(next);
    if (swap) swap.set(block, next);
    return next;
  }

  /** retag for a single block, keeping the caret where it was. */
  function retagKeepingCaret(block, tag) {
    const saved = rememberSelection();
    const swap = new Map();
    const next = retag(block, tag, swap);
    restoreSelection(saved, next, swap);
    return next;
  }

  function selectedBlocks() {
    const r = bodyRange();
    if (!r) return [];
    const first = topBlock(r.startContainer === el.body ? el.body.childNodes[r.startOffset] || el.body.lastChild : r.startContainer);
    const last = topBlock(r.endContainer === el.body ? el.body.childNodes[Math.max(0, r.endOffset - 1)] || el.body.lastChild : r.endContainer);
    if (!first || !last) return [];
    const out = [];
    for (let b = first; b; b = b.nextElementSibling) {
      out.push(b);
      if (b === last) break;
    }
    return out;
  }

  /** Heading / subheading / quote / body text. Applying the type a block already has turns it back into body text. */
  function setBlockType(tag) {
    const blocks = selectedBlocks().filter(b => ['P', 'H2', 'H3', 'BLOCKQUOTE'].includes(b.tagName));
    if (!blocks.length) return;
    const allSame = blocks.every(b => b.tagName.toLowerCase() === tag);
    const target = allSame ? 'p' : tag;
    const saved = rememberSelection();
    const swap = new Map();
    let last = null;
    for (const b of blocks) {
      last = retag(b, target, swap);
      if (target === 'h2' || target === 'h3') {
        // Headings are already bold; drop bold inside them.
        for (const x of $$('b, strong', last)) x.replaceWith(...x.childNodes);
      }
    }
    restoreSelection(saved, last, swap);
    afterEdit();
  }

  /** Turn the selected paragraphs into a list, switch a list's kind, or turn a list back into paragraphs. */
  function toggleList(kind) {
    const blocks = selectedBlocks();
    if (!blocks.length) return;
    const saved = rememberSelection();
    const swap = new Map();
    const first = blocks[0];
    if (first.tagName === 'UL' || first.tagName === 'OL') {
      if (first.tagName.toLowerCase() !== kind) {
        restoreSelection(saved, retag(first, kind, swap), swap);
      } else {
        const paras = [...first.children].map(li => {
          const p = document.createElement('p');
          p.append(...li.childNodes);
          if (!p.firstChild) p.append(lineBreak());
          swap.set(li, p);
          return p;
        });
        if (!paras.length) { const p = document.createElement('p'); p.append(lineBreak()); paras.push(p); }
        first.replaceWith(...paras);
        restoreSelection(saved, paras[paras.length - 1], swap);
      }
      afterEdit();
      return;
    }
    const run = [];
    for (const b of blocks) {
      if (!['P', 'H2', 'H3', 'BLOCKQUOTE'].includes(b.tagName)) break;
      run.push(b);
    }
    if (!run.length) return;
    const list = document.createElement(kind);
    run[0].before(list);
    for (const b of run) {
      const li = document.createElement('li');
      li.append(...b.childNodes);
      if (!li.firstChild) li.append(lineBreak());
      list.append(li);
      b.remove();
      swap.set(b, li);
    }
    restoreSelection(saved, list.lastElementChild, swap);
    afterEdit();
  }

  function insertSectionBreak() {
    const blk = currentBlock();
    if (!blk) return;
    const hr = document.createElement('hr');
    const empty = blk.tagName === 'P' && !blk.textContent.trim();
    if (empty) blk.replaceWith(hr); else blk.after(hr);
    let after = hr.nextElementSibling;
    if (!after || after.tagName === 'HR') {
      after = document.createElement('p');
      after.append(document.createElement('br'));
      hr.after(after);
    }
    placeCaret(after, false);
    afterEdit();
  }

  function applyFormat(kind) {
    if (!bodyRange()) return;
    switch (kind) {
      case 'bold': {
        const blk = currentBlock();
        if (blk && (blk.tagName === 'H2' || blk.tagName === 'H3')) return;
        document.execCommand('bold'); break;
      }
      case 'italic': document.execCommand('italic'); break;
      case 'link': startLink(); return;
      case 'h2': case 'h3': case 'blockquote': case 'p': setBlockType(kind); break;
      case 'ul': case 'ol': toggleList(kind); break;
      case 'hr': insertSectionBreak(); break;
      case 'ai': suggestNext(); return;
    }
    afterEdit();
  }

  /** Housekeeping after anything changes the story. */
  function tidy() {
    const b = el.body;
    for (const node of $$('span, font', b)) node.replaceWith(...node.childNodes);
    for (const node of $$('[style]', b)) node.removeAttribute('style');
    for (const list of $$('p > ul, p > ol, h2 > ul, h2 > ol, h3 > ul, h3 > ol, blockquote > ul, blockquote > ol', b)) {
      const host = list.parentNode;
      if (host.parentNode !== b) continue;
      if (!host.textContent.replace(list.textContent, '').trim()) host.replaceWith(list);
      else host.after(list);
    }
    for (const node of [...b.childNodes]) {
      if (node.nodeType === Node.TEXT_NODE) {
        if (!node.textContent.trim()) { node.remove(); continue; }
        const p = document.createElement('p');
        node.before(p); p.append(node);
        placeCaret(p, true);
      } else if (node.nodeType === Node.ELEMENT_NODE && (node.tagName === 'DIV' || node.tagName === 'H1' || node.tagName === 'PRE')) {
        retagKeepingCaret(node, node.tagName === 'H1' ? 'h2' : 'p');
      } else if (node.nodeType === Node.ELEMENT_NODE && node.tagName === 'BR') {
        const p = document.createElement('p');
        node.before(p); p.append(node);
      }
    }
    for (const hr of $$('p hr, h2 hr, h3 hr, blockquote hr', b)) {
      const host = topBlock(hr);
      if (host) host.after(hr);
    }
    if (!b.firstElementChild) {
      b.innerHTML = '<p><br></p>';
      if (document.activeElement === b) placeCaret(b.firstElementChild, false);
    }
    // A section break at the very end needs a line after it to type on.
    if (b.lastElementChild && b.lastElementChild.tagName === 'HR') {
      const p = document.createElement('p');
      p.append(document.createElement('br'));
      b.append(p);
    }
  }

  function updatePlaceholders() {
    el.title.classList.toggle('is-empty', !el.title.textContent.trim());
    const kids = el.body.children;
    const empty = kids.length <= 1 && (!kids[0] || (kids[0].tagName === 'P' && !kids[0].textContent.trim()));
    el.body.classList.toggle('is-empty', empty);
  }

  let countTimer = null;
  function afterEdit() {
    tidy();
    updatePlaceholders();
    markDirty();
    clearTimeout(countTimer);
    countTimer = setTimeout(updateCount, 120);
    queueSelectionUI();
  }

  /* ================= typing ================= */

  let composing = false;
  el.body.addEventListener('compositionstart', () => { composing = true; });
  el.body.addEventListener('compositionend', () => { composing = false; afterEdit(); });

  const SHORTCUTS = [
    [/^#$/, () => setBlockType('h2')],
    [/^##$/, () => setBlockType('h3')],
    [/^>$/, () => setBlockType('blockquote')],
    [/^[-*]$/, () => toggleList('ul')],
    [/^1[.)]$/, () => toggleList('ol')],
  ];

  function removeTextBeforeCaret(block) {
    const s = getSelection();
    const r = document.createRange();
    r.selectNodeContents(block);
    r.setEnd(s.anchorNode, s.anchorOffset);
    s.removeAllRanges(); s.addRange(r);
    replacing = true;   // our own tidy-up, allowed even when deleting is switched off
    try { document.execCommand('delete'); } finally { replacing = false; }
  }

  el.body.addEventListener('input', e => {
    if (composing || e.isComposing) { updatePlaceholders(); return; }
    if (e.inputType === 'insertText' && e.data === ' ') {
      const blk = currentBlock();
      if (blk && blk.tagName === 'P' && getSelection().isCollapsed) {
        const before = textBeforeCaret(blk).replace(/ /g, ' ');
        if (before.endsWith(' ') && before.length <= 4) {
          const hit = SHORTCUTS.find(([re]) => re.test(before.slice(0, -1)));
          if (hit) { removeTextBeforeCaret(blk); hit[1](); }
        }
      }
    }
    // Deleting everything shouldn't leave the page stuck as a heading or quote.
    if (e.inputType && e.inputType.startsWith('delete') && el.body.children.length === 1) {
      const only = el.body.firstElementChild;
      if (['H2', 'H3', 'BLOCKQUOTE', 'UL', 'OL'].includes(only.tagName) && !only.textContent) {
        const p = document.createElement('p');
        p.append(lineBreak());
        only.replaceWith(p);
        placeCaret(p, false);
      }
    }
    afterEdit();
    keepCaretComfortable();
  });

  // The bar steps aside while keys are going down and comes back when the mouse moves.
  for (const field of [el.body, el.title]) {
    field.addEventListener('keydown', e => {
      if (e.key.length === 1 && !e.metaKey && !e.ctrlKey) html.classList.add('typing');
    });
  }

  // Curly quotes, em dashes and ellipses as you type.
  let replacing = false;
  el.body.addEventListener('beforeinput', e => {
    if (replacing || composing || e.isComposing || !state.settings || !state.settings.smartPunctuation) return;
    if (e.inputType !== 'insertText' || !e.data || e.data.length !== 1) return;
    const s = getSelection();
    if (!s.rangeCount || !s.isCollapsed) return;
    const blk = currentBlock();
    if (!blk) return;
    const anchor = s.anchorNode.nodeType === Node.ELEMENT_NODE ? s.anchorNode : s.anchorNode.parentElement;
    if (anchor && anchor.closest('code')) return;
    const before = textBeforeCaret(blk);
    const prev = before.slice(-1);
    let out = null, eat = 0;
    if (e.data === '"' || e.data === "'") {
      const opening = !prev || /[\s (\[{—–“‘-]/.test(prev);
      out = e.data === '"' ? (opening ? '“' : '”') : (opening ? '‘' : '’');
    } else if (e.data === '-' && prev === '-' && before.slice(-2) !== '--') {
      out = '—'; eat = 1;
    } else if (e.data === '.' && before.endsWith('..') && !before.endsWith('...')) {
      out = '…'; eat = 2;
    }
    if (out === null) return;
    e.preventDefault();
    replacing = true;
    try {
      for (let i = 0; i < eat; i++) s.modify('extend', 'backward', 'character');
      document.execCommand('insertText', false, out);
    } finally { replacing = false; }
  });

  el.body.addEventListener('keydown', e => {
    if (composing || e.isComposing) return;
    const blk = currentBlock();
    if (e.key === 'Enter' && !e.shiftKey && !e.metaKey && !e.ctrlKey && blk) {
      const text = blk.textContent.trim();
      if (blk.tagName === 'P' && /^(---|\*\*\*|___|—-)$/.test(text)) {
        e.preventDefault();
        blk.innerHTML = '<br>';
        placeCaret(blk, false);
        insertSectionBreak();
        return;
      }
      if (['H2', 'H3', 'BLOCKQUOTE'].includes(blk.tagName)) {
        e.preventDefault();
        if (!text) { retagKeepingCaret(blk, 'p'); afterEdit(); return; }
        // Return ends a heading or quote; the next line is ordinary text again.
        const s = getSelection();
        if (!s.isCollapsed) { if (hemingway()) s.collapseToEnd(); else document.execCommand('delete'); }
        const r = getSelection().getRangeAt(0);
        const tail = document.createRange();
        tail.selectNodeContents(blk);
        tail.setStart(r.endContainer, r.endOffset);
        const rest = tail.extractContents();
        const p = document.createElement('p');
        p.append(rest);
        if (!p.textContent && !p.querySelector('br')) p.innerHTML = '<br>';
        if (!blk.textContent && !blk.querySelector('br')) blk.append(document.createElement('br'));
        blk.after(p);
        placeCaret(p, false);
        afterEdit();
        keepCaretComfortable();
        return;
      }
    }
    if (e.key === 'Backspace' && blk && getSelection().isCollapsed) {
      if (['H2', 'H3', 'BLOCKQUOTE'].includes(blk.tagName) && caretAtStart(blk)) {
        e.preventDefault(); retagKeepingCaret(blk, 'p'); afterEdit(); return;
      }
      if (blk === el.body.firstElementChild && blk.tagName === 'P' && !blk.textContent && el.body.children.length === 1) {
        e.preventDefault(); el.title.focus(); placeCaret(el.title, true); return;
      }
      // Backspace just after a section break removes the break.
      const prev = blk.previousElementSibling;
      if (prev && prev.tagName === 'HR' && blk.tagName === 'P' && caretAtStart(blk)) {
        e.preventDefault(); prev.remove(); afterEdit(); return;
      }
    }
    if (e.key === 'Tab') {
      e.preventDefault();
      if (blk && (blk.tagName === 'UL' || blk.tagName === 'OL')) {
        document.execCommand(e.shiftKey ? 'outdent' : 'indent');
        afterEdit();
      }
    }
    if (e.key === 'ArrowUp' && blk === el.body.firstElementChild && caretAtStart(blk)) {
      e.preventDefault(); el.title.focus(); placeCaret(el.title, true);
    }
  });

  el.body.addEventListener('paste', e => {
    const data = e.clipboardData;
    if (!data) return;
    e.preventDefault();
    const rich = data.getData('text/html');
    const plain = data.getData('text/plain');
    let tree;
    if (rich) {
      tree = cleanTree(parseHTML(rich));
      for (const b of [...tree.children]) {
        if (b.tagName !== 'HR' && !b.textContent.trim()) b.remove();
      }
    } else {
      tree = document.createElement('div');
      for (const para of plain.replace(/\r\n?/g, '\n').split(/\n{2,}/)) {
        if (!para.trim()) continue;
        const p = document.createElement('p');
        para.split('\n').forEach((line, i) => { if (i) p.append(document.createElement('br')); p.append(line); });
        tree.append(p);
      }
    }
    if (!tree.children.length) return;
    if (hemingway()) getSelection().collapseToEnd();   // pasting adds; it never replaces
    const single = tree.children.length === 1 && tree.firstElementChild.tagName === 'P';
    document.execCommand('insertHTML', false, single ? tree.firstElementChild.innerHTML : tree.innerHTML);
    afterEdit();
  });

  for (const type of ['dragover', 'drop']) {
    document.addEventListener(type, e => {
      if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')) e.preventDefault();
    });
  }

  el.body.addEventListener('click', e => {
    const a = e.target.closest && e.target.closest('a');
    if (a && (e.metaKey || e.ctrlKey)) { e.preventDefault(); api.openExternal(a.getAttribute('href')); }
    else if (a) e.preventDefault();
  });

  // Clicking the empty space below the text puts the caret at the end.
  el.scroller.addEventListener('mousedown', e => {
    if (e.target === el.scroller || e.target === el.page) {
      e.preventDefault();
      el.body.focus({ preventScroll: true });
      placeCaret(el.body.lastElementChild || el.body, true);
    }
  });

  /* title */
  el.title.addEventListener('keydown', e => {
    if (e.key === 'Enter' || (e.key === 'ArrowDown' && !e.shiftKey)) {
      e.preventDefault();
      el.body.focus({ preventScroll: true });
      placeCaret(el.body.firstElementChild || el.body, false);
    }
  });
  el.title.addEventListener('input', () => {
    if (/[\n\r]/.test(el.title.textContent)) {
      el.title.textContent = el.title.textContent.replace(/[\n\r]+/g, ' ');
      placeCaret(el.title, true);
    }
    if (!el.title.textContent.trim() && el.title.firstChild) el.title.textContent = '';
    updatePlaceholders();
    markDirty();
  });

  /* quiet while typing */
  let lastMouse = null;
  window.addEventListener('mousemove', e => {
    // Chrome also sends "moves" when the page scrolls under a still pointer; those have the same position.
    if (lastMouse && Math.abs(e.clientX - lastMouse.x) + Math.abs(e.clientY - lastMouse.y) < 6) return;
    lastMouse = { x: e.clientX, y: e.clientY };
    html.classList.remove('typing');
  });

  function caretRect() {
    const s = getSelection();
    if (!s.rangeCount) return null;
    const r = s.getRangeAt(0);
    let rect = r.getClientRects()[0];
    if (!rect) {
      const node = r.startContainer.nodeType === Node.ELEMENT_NODE ? r.startContainer : r.startContainer.parentElement;
      rect = node && node.getBoundingClientRect();
    }
    return rect || null;
  }

  function keepCaretComfortable() {
    const rect = caretRect();
    if (!rect) return;
    const smooth = matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
    if (state.settings.typewriter) {
      const delta = rect.top + rect.height / 2 - innerHeight * 0.46;
      if (Math.abs(delta) > 6) el.scroller.scrollBy({ top: delta, behavior: smooth });
    } else {
      const floor = innerHeight - 96;
      if (rect.bottom > floor) el.scroller.scrollBy({ top: rect.bottom - floor + 40, behavior: smooth });
    }
  }

  /* ================= selection-driven UI ================= */

  let mouseDown = false, linking = false, savedRange = null, lastCurrent = null, rafQueued = false;

  function queueSelectionUI() {
    if (rafQueued) return;
    rafQueued = true;
    requestAnimationFrame(() => { rafQueued = false; updateFormatBar(); updatePlus(); markCurrent(); });
  }

  document.addEventListener('selectionchange', () => {
    if (document.activeElement === el.body && bodyRange()) lastBodySelection = rememberSelection();
    if (state.ghost && document.activeElement === el.body && currentBlock() !== state.ghost.block) clearGhost();
    queueSelectionUI();
    if (state.settings && state.settings.wordCount) { clearTimeout(countTimer); countTimer = setTimeout(updateCount, 120); }
  });
  document.addEventListener('mousedown', e => {
    if (!e.target.closest('#format')) mouseDown = true;
    if (!e.target.closest('#settings, #btn-settings')) toggleSettings(false);
    if (!e.target.closest('#timer-pop, #btn-timer, #timer-chip')) toggleTimerPop(false);
    if (!e.target.closest('.menu-wrap')) toggleExportMenu(false);
  });
  document.addEventListener('mouseup', () => { mouseDown = false; queueSelectionUI(); });
  el.scroller.addEventListener('scroll', queueSelectionUI, { passive: true });
  window.addEventListener('resize', queueSelectionUI);
  document.addEventListener('focusin', () => {
    html.classList.toggle('in-body', document.activeElement === el.body);
    queueSelectionUI();
  });

  function markCurrent() {
    const blk = state.settings && state.settings.focusMode && document.activeElement === el.body ? currentBlock() : null;
    if (blk === lastCurrent) return;
    if (lastCurrent) { lastCurrent.classList.remove('is-current'); if (!lastCurrent.className) lastCurrent.removeAttribute('class'); }
    if (blk) blk.classList.add('is-current');
    lastCurrent = blk;
  }

  function hideFormat() { el.format.classList.remove('on', 'linking', 'below'); }

  function updateFormatBar() {
    if (linking) return;
    const r = bodyRange();
    const s = getSelection();
    if (!r || s.isCollapsed || mouseDown || !s.toString().trim()) { hideFormat(); return; }
    positionFormat(r);
    const blk = currentBlock();
    const tag = blk ? blk.tagName : '';
    const anchor = s.anchorNode && (s.anchorNode.nodeType === Node.ELEMENT_NODE ? s.anchorNode : s.anchorNode.parentElement);
    const on = {
      bold: document.queryCommandState('bold') && tag !== 'H2' && tag !== 'H3',
      italic: document.queryCommandState('italic') && tag !== 'BLOCKQUOTE',
      link: !!(anchor && anchor.closest('a')),
      h2: tag === 'H2', h3: tag === 'H3', blockquote: tag === 'BLOCKQUOTE',
    };
    for (const b of $$('[data-format]', el.format)) b.classList.toggle('on', !!on[b.dataset.format]);
  }

  function positionFormat(range) {
    const rect = range.getBoundingClientRect();
    if (!rect.width && !rect.height) { hideFormat(); return; }
    el.format.classList.add('on');
    const w = el.format.offsetWidth, h = el.format.offsetHeight;
    const center = rect.left + rect.width / 2;
    const x = Math.max(8, Math.min(innerWidth - w - 8, center - w / 2));
    let y = Math.max(rect.top, 0) - h - 11;
    const below = y < 8;
    if (below) y = Math.min(rect.bottom, innerHeight - h - 20) + 11;
    el.format.classList.toggle('below', below);
    el.format.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
    el.format.style.setProperty('--arrow', `${Math.max(16, Math.min(w - 16, center - x))}px`);
  }

  el.format.addEventListener('mousedown', e => { if (e.target !== el.linkInput) e.preventDefault(); });
  el.format.addEventListener('click', e => {
    const b = e.target.closest('[data-format]');
    if (b) { applyFormat(b.dataset.format); updateFormatBar(); }
  });

  function startLink() {
    const r = bodyRange();
    if (!r) return;
    const s = getSelection();
    const anchor = s.anchorNode && (s.anchorNode.nodeType === Node.ELEMENT_NODE ? s.anchorNode : s.anchorNode.parentElement);
    const existing = anchor && anchor.closest('a');
    if (existing && s.isCollapsed) {
      const whole = document.createRange(); whole.selectNodeContents(existing);
      s.removeAllRanges(); s.addRange(whole);
    }
    if (existing) { document.execCommand('unlink'); afterEdit(); return; }
    if (s.isCollapsed) { toast('Select some text first, then add the link.'); return; }
    savedRange = r.cloneRange();
    linking = true;
    positionFormat(savedRange);
    el.format.classList.add('on', 'linking');
    positionFormat(savedRange);
    el.linkInput.value = '';
    el.linkInput.focus();
  }

  function endLink(apply) {
    if (!linking) return;
    linking = false;
    el.format.classList.remove('linking');
    el.body.focus({ preventScroll: true });
    const s = getSelection();
    s.removeAllRanges(); s.addRange(savedRange);
    let url = el.linkInput.value.trim();
    if (apply && url) {
      if (!/^[a-z][a-z0-9+.-]*:/i.test(url)) url = (url.includes('@') && !url.includes('/') ? 'mailto:' : 'https://') + url;
      if (SAFE_URL.test(url)) { document.execCommand('createLink', false, url); afterEdit(); }
      else toast('That doesn’t look like a web or email link.');
    }
    queueSelectionUI();
  }
  el.linkInput.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); endLink(true); }
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); endLink(false); }
  });
  el.linkInput.addEventListener('blur', () => setTimeout(() => endLink(false), 0));
  $('#link-cancel').addEventListener('click', () => endLink(false));

  /* "+" beside an empty line */
  let plusBlock = null;
  function updatePlus() {
    const s = getSelection();
    const blk = document.activeElement === el.body && s.isCollapsed ? currentBlock() : null;
    const gutter = el.page.getBoundingClientRect().left;
    const show = !!blk && blk.tagName === 'P' && !blk.textContent.trim() && gutter >= 26 && !blk.hasAttribute('data-ghost');
    if (!show) {
      el.plus.classList.remove('on', 'open'); el.insert.hidden = true; plusBlock = null;
      return;
    }
    if (blk !== plusBlock) { el.plus.classList.remove('open'); el.insert.hidden = true; }
    plusBlock = blk;
    const top = el.body.offsetTop + blk.offsetTop + (blk.offsetHeight - 34) / 2;
    el.plus.style.top = el.insert.style.top = `${top}px`;
    el.plus.classList.add('on');
  }
  el.plus.addEventListener('mousedown', e => e.preventDefault());
  el.insert.addEventListener('mousedown', e => e.preventDefault());
  el.plus.addEventListener('click', () => {
    const open = el.plus.classList.toggle('open');
    el.insert.hidden = !open;
    el.body.classList.toggle('is-empty', false);
    if (!open) updatePlaceholders();
  });
  el.insert.addEventListener('click', e => {
    const b = e.target.closest('[data-insert]');
    if (!b || !plusBlock) return;
    el.body.focus({ preventScroll: true });
    placeCaret(plusBlock, false);
    el.plus.classList.remove('open'); el.insert.hidden = true;
    applyFormat(b.dataset.insert);
  });

  /* ================= drafts ================= */

  function loadBody(source) {
    el.body.textContent = '';
    el.body.append(...cleanTree(parseHTML(source)).childNodes);
    if (!el.body.firstElementChild) el.body.innerHTML = '<p><br></p>';
    tidy();
  }

  function show(doc, { caret = 'end' } = {}) {
    clearTimeout(saveTimer);
    clearGhost();
    lastBodySelection = null;
    state.doc = { id: doc.id, created: doc.created };
    state.dirty = false;
    lastCurrent = null;
    el.title.textContent = doc.title || '';
    loadBody(doc.html);
    updatePlaceholders();
    updateCount();
    setSaveState('saved');
    hideFormat();
    if (!doc.title && isBlank()) {
      el.scroller.scrollTop = 0;
      el.title.focus();
    } else {
      el.body.focus({ preventScroll: true });
      placeCaret(el.body.lastElementChild || el.body, caret === 'end');
      if (caret === 'end') requestAnimationFrame(() => {
        const rect = caretRect();
        if (rect && rect.bottom > innerHeight * 0.7) el.scroller.scrollBy({ top: rect.bottom - innerHeight * 0.55 });
        else if (rect && rect.top < 80) el.scroller.scrollTop = 0;
      });
      else el.scroller.scrollTop = 0;
    }
  }

  async function openDraft(id) {
    await save();
    const doc = await api.openDoc(id);
    if (!doc) { toast('That draft couldn’t be opened.'); return refreshDrafts(); }
    closePanels();
    show(doc);
  }

  async function newDraft() {
    await save();
    closePanels();
    if (state.doc && isBlank()) { el.title.focus(); return; }
    show(await api.newDoc());
  }

  const sameDay = (a, b) => a.toDateString() === b.toDateString();
  function niceDate(ms, withTime) {
    const d = new Date(ms), now = new Date();
    const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    const yesterday = new Date(now); yesterday.setDate(now.getDate() - 1);
    if (sameDay(d, now)) return withTime === 'day' ? 'Today' : time;
    if (sameDay(d, yesterday)) return 'Yesterday';
    const opts = withTime === 'day'
      ? { weekday: 'long', month: 'long', day: 'numeric', ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}) }
      : { month: 'short', day: 'numeric', ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}) };
    return d.toLocaleDateString([], opts);
  }

  function make(tag, props = {}, ...kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k === 'class') n.className = v;
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else if (k === 'text') n.textContent = v;
      else n.setAttribute(k, v);
    }
    n.append(...kids.filter(k => k !== null && k !== undefined));
    return n;
  }

  async function refreshDrafts() {
    const list = el.draftList;
    const q = el.draftSearch.value.trim().toLowerCase();
    $('#drafts-heading').textContent = state.showingDeleted ? 'Recently deleted' : 'Your drafts';
    $('#btn-deleted').textContent = state.showingDeleted ? 'Back to your drafts' : 'Recently deleted';
    $('#btn-new').hidden = state.showingDeleted;
    el.draftSearch.hidden = state.showingDeleted;
    const docs = state.showingDeleted ? await api.listDeleted() : await api.listDocs();
    list.textContent = '';

    if (state.showingDeleted) {
      if (!docs.length) { list.append(make('div', { class: 'empty' }, make('strong', { text: 'Nothing here' }), 'Deleted drafts wait here for 30 days before they’re removed.')); return; }
      for (const d of docs) {
        list.append(make('div', { class: 'confirm' },
          make('span', {}, make('span', { class: 'item-title' + (d.title ? '' : ' untitled'), text: d.title || 'Untitled' }),
            make('span', { class: 'item-meta', text: `Deleted ${niceDate(d.deletedAt)} · ${plural(d.words, 'word')}` })),
          make('button', { class: 'pill', text: 'Put back', onclick: async () => { await api.restoreDeleted(d.id); toast('Draft put back'); refreshDrafts(); } })));
      }
      return;
    }

    const shown = q ? docs.filter(d => (d.title + ' ' + d.snippet).toLowerCase().includes(q)) : docs;
    if (!shown.length) {
      list.append(make('div', { class: 'empty' }, ...(q
        ? [make('strong', { text: 'No drafts match' }), 'Try a different word from the title or opening lines.']
        : [make('strong', { text: 'No drafts yet' }), 'Whatever you write appears here as soon as you start typing.'])));
      return;
    }
    for (const d of shown) {
      if (state.confirmDelete === d.id) {
        list.append(make('div', { class: 'confirm' },
          make('span', { text: `Delete “${d.title || 'Untitled'}”?` }),
          make('button', { class: 'pill danger', text: 'Delete', onclick: () => deleteDraft(d.id) }),
          make('button', { class: 'pill', text: 'Keep', onclick: () => { state.confirmDelete = null; refreshDrafts(); } })));
        continue;
      }
      const row = make('div', { class: 'item' + (state.doc && d.id === state.doc.id ? ' current' : ''), role: 'button', tabindex: '0',
        onclick: () => openDraft(d.id),
        onkeydown: e => { if (e.key === 'Enter' && e.target === row) openDraft(d.id); } },
        make('span', { class: 'item-title' + (d.title ? '' : ' untitled'), text: d.title || 'Untitled' }),
        d.snippet ? make('span', { class: 'item-snippet', text: d.snippet }) : null,
        make('span', { class: 'item-meta', text: `${niceDate(d.updated)} · ${plural(d.words, 'word')}` }),
        make('button', { class: 'item-x', title: 'Delete draft', 'aria-label': 'Delete draft',
          onclick: e => { e.stopPropagation(); state.confirmDelete = d.id; refreshDrafts(); } }, '✕'));
      list.append(row);
    }
  }

  async function deleteDraft(id) {
    state.confirmDelete = null;
    const wasCurrent = state.doc && state.doc.id === id;
    if (wasCurrent) { clearTimeout(saveTimer); await save(); }
    await api.deleteDoc(id);
    toast('Moved to Recently deleted');
    if (wasCurrent) {
      const rest = await api.listDocs();
      const next = rest[0] ? await api.openDoc(rest[0].id) : await api.newDoc();
      state.dirty = false;
      show(next);
    }
    refreshDrafts();
  }

  /* ================= version history ================= */

  async function refreshHistory() {
    const mins = state.settings.backupMinutes;
    el.historyNote.textContent = `A version is kept every ${mins} minutes while you write, and whenever you switch drafts or quit. Older days keep their last version.`;
    const list = el.historyList;
    list.textContent = '';
    const versions = state.doc ? await api.listVersions(state.doc.id) : [];
    if (!versions.length) {
      list.append(make('div', { class: 'empty' }, make('strong', { text: 'No versions yet' }), `The first one is kept ${mins} minutes after you start a draft.`));
      return;
    }
    let day = '';
    for (const v of versions) {
      const label = niceDate(v.time, 'day');
      if (label !== day) { day = label; list.append(make('div', { class: 'day', text: label })); }
      list.append(make('button', { class: 'item version', onclick: () => previewVersion(v) },
        make('time', { text: new Date(v.time).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) }),
        make('span', { text: plural(v.words, 'word') })));
    }
  }

  async function previewVersion(v) {
    const doc = await api.readVersion(state.doc.id, v.name);
    if (!doc) { toast('That version couldn’t be read.'); return; }
    state.version = v;
    const when = new Date(v.time).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    $('#version-label').textContent = `Version from ${when} — ${plural(v.words, 'word')}`;
    $('#version-title').textContent = doc.title || 'Untitled';
    const body = $('#version-body');
    body.textContent = '';
    body.append(...cleanTree(parseHTML(doc.html)).childNodes);
    el.versionView.hidden = false;
    $('#btn-version-close').focus();
  }

  async function restoreVersion() {
    if (!state.version || !state.doc) return;
    await save();
    const doc = await api.restoreVersion(state.doc.id, state.version.name);
    el.versionView.hidden = true;
    state.version = null;
    if (!doc) { toast('That version couldn’t be restored.'); return; }
    closePanels();
    show(doc, { caret: 'start' });
    toast('Version restored. What you had before is in the history too.', 4200);
  }

  async function backUpNow() {
    await save();
    if (!state.doc || isBlank()) { toast('Nothing to back up yet'); return; }
    const r = await api.backUpNow(state.doc.id);
    toast(r.made ? 'Backed up' : 'Already backed up — nothing has changed');
    if (el.history.classList.contains('open')) refreshHistory();
  }

  /* ================= export ================= */

  const mdEscape = s => s.replace(/([\\`*_\[\]])/g, '\\$1');
  function mdWrap(mark, inner) {
    const m = inner.match(/^(\s*)([\s\S]*?)(\s*)$/);
    return m[2] ? `${m[1]}${mark}${m[2]}${mark}${m[3]}` : inner;
  }
  function mdInline(node) {
    let out = '';
    for (const n of node.childNodes) {
      if (n.nodeType === Node.TEXT_NODE) { out += mdEscape(n.textContent.replace(/ /g, ' ')); continue; }
      if (n.nodeType !== Node.ELEMENT_NODE) continue;
      const inner = mdInline(n);
      switch (n.tagName) {
        case 'B': case 'STRONG': out += mdWrap('**', inner); break;
        case 'I': case 'EM': out += mdWrap('*', inner); break;
        case 'S': out += mdWrap('~~', inner); break;
        case 'CODE': out += '`' + n.textContent + '`'; break;
        case 'A': out += `[${inner}](${n.getAttribute('href')})`; break;
        case 'BR': out += n.nextSibling ? '  \n' : ''; break;
        case 'UL': case 'OL': break;   // nested lists are handled by mdList
        default: out += inner;
      }
    }
    return out;
  }
  function mdList(list, depth) {
    const lines = [];
    let n = 0;
    for (const li of list.children) {
      // Indenting with Tab can leave a list sitting directly inside a list.
      if (li.tagName === 'UL' || li.tagName === 'OL') { lines.push(mdList(li, depth + 1)); continue; }
      const marker = list.tagName === 'OL' ? `${++n}.` : '-';
      lines.push(`${'    '.repeat(depth)}${marker} ${mdInline(li).trim()}`);
      for (const sub of li.children) if (sub.tagName === 'UL' || sub.tagName === 'OL') lines.push(mdList(sub, depth + 1));
    }
    return lines.join('\n');
  }
  function toMarkdown(title, tree) {
    const parts = [];
    if (title) parts.push(`# ${mdEscape(title)}`);
    for (const b of tree.children) {
      const text = () => mdInline(b).trim();
      switch (b.tagName) {
        case 'H2': parts.push(`## ${text()}`); break;
        case 'H3': parts.push(`### ${text()}`); break;
        case 'BLOCKQUOTE': parts.push(text().split('\n').map(l => `> ${l}`).join('\n')); break;
        case 'UL': case 'OL': parts.push(mdList(b, 0)); break;
        case 'HR': parts.push('---'); break;
        default: { const t = text(); if (t) parts.push(t.replace(/^(#{1,6} |> |[-+] |\d+[.)] )/, '\\$1')); }
      }
    }
    return parts.join('\n\n') + '\n';
  }
  function toPlain(title, tree) {
    const parts = [];
    if (title) parts.push(title);
    const lines = n => { const t = document.createElement('div'); t.innerHTML = n.innerHTML.replace(/<br\s*\/?>/gi, '\n'); return t.textContent.trim(); };
    const list = (l, depth) => {
      let n = 0;
      return [...l.children].map(li => {
        if (li.tagName === 'UL' || li.tagName === 'OL') return list(li, depth + 1);
        const own = li.cloneNode(true); for (const s of $$('ul, ol', own)) s.remove();
        const subs = [...li.children].filter(c => c.tagName === 'UL' || c.tagName === 'OL').map(s => list(s, depth + 1));
        return [`${'  '.repeat(depth)}${l.tagName === 'OL' ? `${++n}.` : '•'} ${own.textContent.trim()}`, ...subs].join('\n');
      }).join('\n');
    };
    for (const b of tree.children) {
      if (b.tagName === 'HR') parts.push('* * *');
      else if (b.tagName === 'UL' || b.tagName === 'OL') parts.push(list(b, 0));
      else { const t = lines(b); if (t) parts.push(t); }
    }
    return parts.join('\n\n') + '\n';
  }
  function toWebPage(title, tree) {
    const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title || 'Untitled')}</title>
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
${title ? `<h1>${esc(title)}</h1>\n` : ''}${[...tree.children].map(b => b.outerHTML).join('\n')}
</body>
</html>
`;
  }

  async function exportAs(format) {
    toggleExportMenu(false);
    if (format === 'docs') return copyDraft();
    await save();
    if (isBlank()) { toast('There’s nothing to export yet'); return; }
    const title = getTitle();
    const tree = cleanTree(el.body);
    for (const b of [...tree.children]) if (b.tagName === 'P' && !b.textContent.trim()) b.remove();
    const content = format === 'md' ? toMarkdown(title, tree) : format === 'txt' ? toPlain(title, tree) : format === 'html' ? toWebPage(title, tree) : null;
    closePanels();
    hideFormat();
    const r = await api.exportDoc({ format, title, content });
    if (r && r.ok) toast(`Exported ${r.file}`);
    else if (r && r.error) toast('The export couldn’t be written. Try a different folder.', 4200);
  }

  /* ================= panels ================= */

  function setDrawer(drawer, open) {
    drawer.classList.toggle('open', open);
    drawer.inert = !open;
    el.scrim.classList.toggle('on', el.drafts.classList.contains('open') || el.history.classList.contains('open'));
  }

  function closePanels() {
    const wasOpen = el.drafts.classList.contains('open') || el.history.classList.contains('open');
    setDrawer(el.drafts, false);
    setDrawer(el.history, false);
    toggleSettings(false);
    toggleExportMenu(false);
    state.confirmDelete = null;
    if (wasOpen && el.versionView.hidden) focusBody();
  }

  async function openDrafts(deleteCurrent) {
    await save();
    setDrawer(el.history, false);
    toggleSettings(false);
    state.showingDeleted = false;
    state.confirmDelete = deleteCurrent && state.doc && !isBlank() ? state.doc.id : null;
    el.draftSearch.value = '';
    await refreshDrafts();
    setDrawer(el.drafts, true);
    if (!deleteCurrent) el.draftSearch.focus();
  }

  async function openHistory() {
    await save();
    setDrawer(el.drafts, false);
    toggleSettings(false);
    await refreshHistory();
    setDrawer(el.history, true);
    $('#btn-backup-now').focus();
  }

  function toggleSettings(open) {
    const next = open === undefined ? el.settings.hidden : open;
    if (next) $('#timer-pop').hidden = true;
    el.settings.hidden = !next;
    $('#btn-settings').setAttribute('aria-expanded', String(next));
    if (!next) html.classList.remove('show-guides');
  }
  function toggleExportMenu(open) {
    const next = open === undefined ? el.exportMenu.hidden : open;
    el.exportMenu.hidden = !next;
    $('#btn-export').setAttribute('aria-expanded', String(next));
  }
  function toggleHelp(open) {
    el.help.hidden = open === undefined ? !el.help.hidden : !open;
    if (!el.help.hidden) $('#btn-help-close').focus(); else focusBody();
  }

  let toastTimer = null;
  function toast(message, ms = 2600) {
    el.toast.textContent = message;
    el.toast.classList.add('on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.toast.classList.remove('on'), ms);
  }

  $('#btn-drafts').addEventListener('click', () => el.drafts.classList.contains('open') ? closePanels() : openDrafts());
  $('#btn-history').addEventListener('click', () => el.history.classList.contains('open') ? closePanels() : openHistory());
  el.saveState.addEventListener('click', () => openHistory());
  $('#btn-settings').addEventListener('click', () => toggleSettings());
  $('#btn-export').addEventListener('click', () => toggleExportMenu());
  el.exportMenu.addEventListener('click', e => { const b = e.target.closest('[data-export]'); if (b) exportAs(b.dataset.export); });
  el.scrim.addEventListener('click', closePanels);
  $('#btn-new').addEventListener('click', newDraft);
  el.draftSearch.addEventListener('input', refreshDrafts);
  $('#btn-deleted').addEventListener('click', () => { state.showingDeleted = !state.showingDeleted; state.confirmDelete = null; refreshDrafts(); });
  $('#btn-backup-now').addEventListener('click', backUpNow);
  $('#btn-reveal-backups').addEventListener('click', () => api.reveal('backups'));
  $('#btn-restore').addEventListener('click', restoreVersion);
  $('#btn-version-close').addEventListener('click', () => { el.versionView.hidden = true; state.version = null; });
  $('#btn-help-close').addEventListener('click', () => toggleHelp(false));
  el.help.addEventListener('mousedown', e => { if (e.target === el.help) toggleHelp(false); });

  el.count.addEventListener('mousedown', e => e.preventDefault());
  el.count.addEventListener('click', () => {
    const order = ['words', 'characters', 'time'];
    const next = order[(order.indexOf(state.settings.countMode) + 1) % order.length];
    state.settings.countMode = next;
    updateCount();
    api.setSettings({ countMode: next });
  });

  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape') return;
    if (!el.help.hidden) toggleHelp(false);
    else if (!el.versionView.hidden) { el.versionView.hidden = true; state.version = null; }
    else if (!el.settings.hidden || !el.exportMenu.hidden || !$('#timer-pop').hidden) { toggleSettings(false); toggleExportMenu(false); toggleTimerPop(false); focusBody(); }
    else if (el.drafts.classList.contains('open') || el.history.classList.contains('open')) closePanels();
  });

  /* ================= settings ================= */

  const widthFromSlider = v => Math.round(MAX_WIDTH - (v / 100) * (MAX_WIDTH - MIN_WIDTH));
  const sliderFromWidth = w => Math.round(((MAX_WIDTH - w) / (MAX_WIDTH - MIN_WIDTH)) * 100);
  const dark = matchMedia('(prefers-color-scheme: dark)');

  function applySettings(s, info) {
    const wasHemingway = !!(state.settings && state.settings.hemingway);
    state.settings = s;
    if (info) state.info = info;
    html.dataset.theme = s.theme === 'auto' ? (dark.matches ? 'dark' : 'light') : s.theme;
    html.dataset.font = s.font;
    html.style.setProperty('--size', `${s.font === 'mono' ? Math.round(s.fontSize * 0.86) : s.fontSize}px`);
    html.style.setProperty('--width', `${s.lineWidth}px`);
    html.style.setProperty('--leading', String(LEADING[s.lineSpacing] || LEADING.regular));
    html.classList.toggle('focus-mode', !!s.focusMode);
    html.classList.toggle('no-lights', !state.info.mac || !!state.fullscreen);
    el.body.spellcheck = el.title.spellcheck = !!s.spellcheck;

    for (const b of $$('[data-theme-choice]')) b.setAttribute('aria-checked', String(b.dataset.themeChoice === s.theme));
    for (const b of $$('[data-font-choice]')) b.setAttribute('aria-checked', String(b.dataset.fontChoice === s.font));
    for (const b of $$('[data-spacing-choice]')) b.setAttribute('aria-checked', String(b.dataset.spacingChoice === s.lineSpacing));
    for (const c of $$('[data-setting]')) c.checked = !!s[c.dataset.setting];
    $('#set-size').value = s.fontSize; $('#out-size').textContent = `${s.fontSize} px`;
    const m = sliderFromWidth(s.lineWidth);
    $('#set-margins').value = m; $('#out-margins').textContent = m <= 12 ? 'Narrow' : m >= 80 ? 'Wide' : 'Medium';
    $('#set-backup').value = String(s.backupMinutes);
    $('#backup-folder').textContent = state.info.backupFolder || '';
    $('#btn-folder-reset').hidden = !state.info.backupIsCustom;
    el.mode.hidden = !s.hemingway;
    if (s.hemingway && !wasHemingway && state.doc) toast('Hemingway mode: nothing can be deleted until you turn it off.', 4200);
    $('#set-model').value = s.aiModel;
    $('#ai-key-empty').hidden = !!state.info.aiKey;
    $('#ai-key-set').hidden = !state.info.aiKey;
    renderTimer();
    updateCount();
    markCurrent();
    queueSelectionUI();
  }

  let settingTimer = null, pendingPatch = {};
  function change(patch, live) {
    applySettings({ ...state.settings, ...patch });
    pendingPatch = { ...pendingPatch, ...patch };
    clearTimeout(settingTimer);
    settingTimer = setTimeout(() => {
      const send = pendingPatch;
      pendingPatch = {};
      api.setSettings(send);
    }, live ? 140 : 0);
  }

  el.settings.addEventListener('click', e => {
    const t = e.target.closest('[data-theme-choice]'); if (t) return change({ theme: t.dataset.themeChoice });
    const f = e.target.closest('[data-font-choice]'); if (f) return change({ font: f.dataset.fontChoice });
    const l = e.target.closest('[data-spacing-choice]'); if (l) return change({ lineSpacing: l.dataset.spacingChoice });
  });
  el.settings.addEventListener('change', e => {
    if (e.target.dataset.setting) change({ [e.target.dataset.setting]: e.target.checked });
    if (e.target.id === 'set-backup') change({ backupMinutes: Number(e.target.value) });
    if (e.target.id === 'set-margins') html.classList.remove('show-guides');
  });
  $('#set-size').addEventListener('input', e => change({ fontSize: Number(e.target.value) }, true));
  $('#set-margins').addEventListener('input', e => { html.classList.add('show-guides'); change({ lineWidth: widthFromSlider(Number(e.target.value)) }, true); });
  $('#set-margins').addEventListener('pointerup', () => html.classList.remove('show-guides'));
  $('#btn-folder-show').addEventListener('click', () => api.reveal('backups'));
  $('#btn-folder-change').addEventListener('click', () => api.chooseBackupFolder());
  $('#btn-folder-reset').addEventListener('click', () => api.resetBackupFolder());
  dark.addEventListener('change', () => applySettings(state.settings));

  api.onSettings((s, info) => applySettings(s, info));

  api.onMenu((action, arg) => {
    switch (action) {
      case 'new': newDraft(); break;
      case 'drafts': el.drafts.classList.contains('open') ? closePanels() : openDrafts(); break;
      case 'delete': openDrafts(true); break;
      case 'backup': backUpNow(); break;
      case 'history': el.history.classList.contains('open') ? closePanels() : openHistory(); break;
      case 'export': exportAs(arg); break;
      case 'format': if (document.activeElement === el.body) applyFormat(arg); break;
      case 'settings': toggleSettings(true); break;
      case 'help': toggleHelp(); break;
      case 'suggest': suggestNext(); break;
      case 'timer': toggleTimer(); break;
      case 'timer-reset': resetTimer(); break;
      case 'copy-draft': copyDraft(); break;
      case 'fullscreen': state.fullscreen = !!arg; applySettings(state.settings); break;
    }
  });

  /* ================= Hemingway mode: no deleting ================= */

  const hemingway = () => !!(state.settings && state.settings.hemingway);
  let nudgeTimer = null;
  function nudgeMode() {
    el.mode.classList.add('nudge');
    clearTimeout(nudgeTimer);
    nudgeTimer = setTimeout(() => el.mode.classList.remove('nudge'), 450);
  }

  /** Runs before every edit. Anything that would remove text is refused; typing over a selection types after it instead. */
  function hemingwayGuard(e) {
    if (!hemingway() || replacing) return;
    const t = e.inputType || '';
    if (/Composition/.test(t)) return;
    if (t.startsWith('delete') || t.startsWith('history') || t === 'insertReplacementText' || t === 'insertFromDrop') {
      e.preventDefault();
      e.stopImmediatePropagation();
      nudgeMode();
      return;
    }
    const s = getSelection();
    if (t.startsWith('insert') && s.rangeCount && !s.isCollapsed) {
      // Chrome has already decided to replace the selection, so do the insert by hand at its end.
      e.preventDefault();
      e.stopImmediatePropagation();
      s.collapseToEnd();
      replacing = true;
      try {
        if (t === 'insertParagraph') document.execCommand('insertParagraph');
        else if (t === 'insertLineBreak') document.execCommand('insertLineBreak');
        else if (e.data) document.execCommand('insertText', false, e.data);
      } finally { replacing = false; }
    }
  }
  function hemingwayKeys(e) {
    if (!hemingway()) return;
    if (e.key === 'Backspace' || e.key === 'Delete') {
      e.preventDefault();
      e.stopImmediatePropagation();
      nudgeMode();
    }
  }
  for (const field of [el.body, el.title]) {
    field.addEventListener('beforeinput', hemingwayGuard, true);
    field.addEventListener('keydown', hemingwayKeys, true);
  }
  el.mode.addEventListener('mousedown', e => e.preventDefault());
  el.mode.addEventListener('click', () => change({ hemingway: false }));

  /* ================= copying out: Google Docs, Word, Mail ================= */

  const escapeHTML = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  /**
   * Clean HTML for the clipboard: real headings and lists, no fonts or colours,
   * so the text takes on the styles of whatever document it lands in.
   */
  function richHTML(tree, title) {
    const out = [];
    if (title) out.push(`<h1>${escapeHTML(title)}</h1>`);
    for (const b of tree.children) {
      switch (b.tagName) {
        case 'P': if (b.textContent.trim()) out.push(`<p style="margin:0 0 12pt 0">${b.innerHTML}</p>`); break;
        case 'H2': out.push(`<h2>${b.innerHTML}</h2>`); break;
        case 'H3': out.push(`<h3>${b.innerHTML}</h3>`); break;
        // Google Docs has no quote style; an indented italic paragraph is what survives the paste.
        case 'BLOCKQUOTE': out.push(`<p style="margin:0 36pt 12pt 36pt"><i>${b.innerHTML}</i></p>`); break;
        case 'UL': case 'OL': {
          const list = b.cloneNode(true);
          // A list sitting directly inside a list belongs in the item before it.
          for (const inner of $$('ul > ul, ul > ol, ol > ul, ol > ol', list)) {
            const prev = inner.previousElementSibling;
            if (prev && prev.tagName === 'LI') prev.append(inner);
          }
          out.push(list.outerHTML);
          break;
        }
        case 'HR': out.push('<hr>'); break;
      }
    }
    return `<meta charset="utf-8">${out.join('')}`;
  }

  /** Copying a selection puts the same clean HTML on the clipboard, whatever theme or font is on screen. */
  function copySelection(e) {
    const s = getSelection();
    if (!s.rangeCount || s.isCollapsed || !e.clipboardData) return false;
    const range = s.getRangeAt(0);
    if (!el.body.contains(range.commonAncestorContainer)) return false;
    let holder = document.createElement('div');
    holder.append(range.cloneContents());
    // Re-create what the selection sat inside: bold, a link, a list.
    let ctx = range.commonAncestorContainer;
    if (ctx.nodeType !== Node.ELEMENT_NODE) ctx = ctx.parentElement;
    for (; ctx && ctx !== el.body; ctx = ctx.parentElement) {
      if (!INLINES.has(ctx.tagName) && ctx.tagName !== 'UL' && ctx.tagName !== 'OL') continue;
      const wrap = ctx.cloneNode(false);
      wrap.append(...holder.childNodes);
      holder = document.createElement('div');
      holder.append(wrap);
    }
    const clean = document.createElement('div');
    sanitizeInto(holder, clean);
    const blocks = [...clean.children].some(isBlockEl);
    const markup = blocks ? richHTML(normalizeBlocks(clean)) : `<meta charset="utf-8">${clean.innerHTML}`;
    e.clipboardData.setData('text/html', markup);
    e.clipboardData.setData('text/plain', s.toString());
    e.preventDefault();
    return true;
  }
  el.body.addEventListener('copy', copySelection);
  el.body.addEventListener('cut', e => {
    if (hemingway()) { e.preventDefault(); nudgeMode(); return; }
    if (copySelection(e)) document.execCommand('delete');
  });

  async function copyDraft() {
    if (isBlank()) { toast('There’s nothing to copy yet'); return; }
    const tree = cleanTree(el.body);
    const title = getTitle();
    await api.copyRich({ html: richHTML(tree, title), text: toPlain(title, tree) });
    toast('Draft copied. Paste it into a Google Doc.');
  }

  /* ================= countdown timer ================= */

  const timer = { status: 'idle', endAt: 0, left: 0, total: 0, startWords: 0, tick: null };
  const two = n => String(n).padStart(2, '0');
  function clock(ms) {
    const s = Math.max(0, Math.ceil(ms / 1000));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
    return h ? `${h}:${two(m)}:${two(s % 60)}` : `${m}:${two(s % 60)}`;
  }
  const wordsNow = () => countWords(el.body.innerText || '');

  function renderTimer() {
    if (!state.settings) return;
    const waiting = timer.status === 'idle' || timer.status === 'done';
    const ms = timer.status === 'idle' ? state.settings.timerMinutes * 60000 : timer.status === 'running' ? timer.endAt - Date.now() : timer.left;
    $('#timer-face').textContent = clock(ms);
    el.timerChip.hidden = timer.status === 'idle';
    el.timerChip.dataset.status = timer.status;
    el.timerChip.textContent = timer.status === 'done' ? 'Time’s up' : timer.status === 'paused' ? `${clock(ms)} paused` : clock(ms);
    $('#timer-start').textContent = { idle: 'Start', running: 'Pause', paused: 'Resume', done: 'Start again' }[timer.status];
    const min = $('#timer-min');
    if (document.activeElement !== min) min.value = state.settings.timerMinutes;
    min.disabled = !waiting;
    for (const b of $$('#timer-presets button')) {
      b.disabled = !waiting;
      b.setAttribute('aria-pressed', String(Number(b.dataset.min) === state.settings.timerMinutes));
    }
    $('#btn-timer').classList.toggle('active', timer.status === 'running');
  }

  function runTimer() {
    timer.status = 'running';
    timer.endAt = Date.now() + timer.left;
    clearInterval(timer.tick);
    timer.tick = setInterval(() => (timer.endAt - Date.now() <= 0 ? finishTimer() : renderTimer()), 250);
    renderTimer();
  }
  function startTimer() {
    timer.total = timer.left = state.settings.timerMinutes * 60000;
    timer.startWords = wordsNow();
    runTimer();
  }
  function pauseTimer() {
    timer.left = Math.max(0, timer.endAt - Date.now());
    timer.status = 'paused';
    clearInterval(timer.tick);
    renderTimer();
  }
  function resetTimer() {
    clearInterval(timer.tick);
    timer.status = 'idle';
    renderTimer();
  }
  function finishTimer() {
    clearInterval(timer.tick);
    timer.status = 'done';
    timer.left = 0;
    renderTimer();
    const written = Math.max(0, wordsNow() - timer.startWords);
    const minutes = Math.max(1, Math.round(timer.total / 60000));
    toast(`Time’s up. ${plural(written, 'word')} in ${plural(minutes, 'minute')}.`, 9000);
    if (state.settings.timerChime) chime();
    api.timerDone();
  }
  function toggleTimer() {
    if (timer.status === 'running') pauseTimer();
    else if (timer.status === 'paused') runTimer();
    else startTimer();
  }
  /** + and − set the length before starting, and add or take a minute once the clock is running. */
  function nudgeTimer60(dir) {
    if (timer.status === 'running' || timer.status === 'paused') {
      const left = (timer.status === 'running' ? timer.endAt - Date.now() : timer.left) + dir * 60000;
      if (left < 1000) return;
      timer.total = Math.max(60000, timer.total + dir * 60000);
      timer.left = left;
      if (timer.status === 'running') timer.endAt = Date.now() + left;
      renderTimer();
    } else {
      setTimerMinutes(state.settings.timerMinutes + dir);
    }
  }
  function setTimerMinutes(n) {
    n = Math.min(180, Math.max(1, Math.round(Number(n) || 0)));
    if (timer.status === 'done') timer.status = 'idle';
    change({ timerMinutes: n });
  }

  function chime() {
    try {
      const ctx = new AudioContext();
      const t0 = ctx.currentTime + 0.05;
      [[659.25, 0], [880, 0.24], [1318.5, 0.48]].forEach(([freq, at]) => {
        const osc = ctx.createOscillator(), gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.0001, t0 + at);
        gain.gain.exponentialRampToValueAtTime(0.16, t0 + at + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, t0 + at + 1.5);
        osc.connect(gain).connect(ctx.destination);
        osc.start(t0 + at);
        osc.stop(t0 + at + 1.6);
      });
      setTimeout(() => ctx.close(), 3000);
    } catch { /* no sound device: the toast still says it */ }
  }

  function toggleTimerPop(open) {
    const pop = $('#timer-pop');
    const next = open === undefined ? pop.hidden : open;
    if (next) toggleSettings(false);
    pop.hidden = !next;
    $('#btn-timer').setAttribute('aria-expanded', String(next));
    if (next) renderTimer();
  }
  $('#btn-timer').addEventListener('click', () => toggleTimerPop());
  el.timerChip.addEventListener('mousedown', e => e.preventDefault());
  el.timerChip.addEventListener('click', () => (timer.status === 'done' ? resetTimer() : toggleTimerPop()));
  $('#timer-start').addEventListener('click', () => {
    toggleTimer();
    if (timer.status === 'running') { toggleTimerPop(false); focusBody(); }
  });
  $('#timer-reset').addEventListener('click', resetTimer);
  $('#timer-minus').addEventListener('click', () => nudgeTimer60(-1));
  $('#timer-plus').addEventListener('click', () => nudgeTimer60(1));
  $('#timer-min').addEventListener('change', e => setTimerMinutes(e.target.value));
  $('#timer-presets').addEventListener('click', e => { const b = e.target.closest('[data-min]'); if (b && !b.disabled) setTimerMinutes(b.dataset.min); });
  $('#timer-pop').addEventListener('change', e => { if (e.target.dataset.setting) change({ [e.target.dataset.setting]: e.target.checked }); });

  /* ================= suggested next line ================= */

  let ghostTicket = 0;

  function blockText(b) {
    if (b.tagName === 'HR') return '* * *';
    const text = (b.innerText || '').trim();
    if (!text) return '';
    return b.tagName === 'H2' ? `# ${text}` : b.tagName === 'H3' ? `## ${text}` : text;
  }

  function clearGhost() {
    ghostTicket++;
    const g = state.ghost;
    state.ghost = null;
    $('#ghost-hint').hidden = true;
    if (g && g.block) { g.block.removeAttribute('data-ghost'); g.block.removeAttribute('data-ghost-state'); }
    queueSelectionUI();   // the "+" comes back on the now-empty line
  }

  function placeGhostHint() {
    const g = state.ghost;
    const hint = $('#ghost-hint');
    if (!g || g.loading || !g.block.isConnected) { hint.hidden = true; return; }
    hint.style.top = `${el.body.offsetTop + g.block.offsetTop + g.block.offsetHeight + 5}px`;
    hint.hidden = false;
  }

  function acceptGhost() {
    const g = state.ghost;
    if (!g || g.loading || !g.text) return;
    const { block, text } = g;
    clearGhost();
    el.body.focus({ preventScroll: true });
    placeCaret(block, false);
    replacing = true;
    try { document.execCommand('insertText', false, text); } finally { replacing = false; }
    afterEdit();
    keepCaretComfortable();
  }

  function needKey(message) {
    toast(message, 4500);
    toggleTimerPop(false);
    toggleSettings(true);
    const input = $('#ai-key');
    if (!$('#ai-key-empty').hidden) { input.scrollIntoView({ block: 'center' }); input.focus(); }
  }

  /** ⌘J: ask for the first sentence of the next paragraph and show it in grey where it would go. */
  async function suggestNext() {
    if (!state.doc) return;
    if (!el.body.textContent.trim() && !getTitle()) { toast('Write a few lines first. Suggestions follow from what’s on the page.', 4000); return; }
    if (!state.info.aiKey) { needKey('Add an Anthropic API key to turn on suggestions.'); return; }

    let target, seen = [];
    if (state.ghost && state.ghost.block.isConnected) {
      target = state.ghost.block;
      seen = state.ghost.seen;
      clearGhost();
    } else {
      if (document.activeElement !== el.body) focusBody();
      const here = currentBlock() || el.body.lastElementChild;
      if (here.tagName === 'P' && !here.textContent.trim()) {
        target = here;
      } else {
        target = document.createElement('p');
        target.append(lineBreak());
        here.after(target);
      }
    }
    placeCaret(target, false);
    afterEdit();

    const all = [...el.body.children];
    const at = all.indexOf(target);
    const before = all.slice(0, at).map(blockText).filter(Boolean).join('\n\n');
    const after = all.slice(at + 1).map(blockText).filter(Boolean).join('\n\n');

    const ticket = ++ghostTicket;
    state.ghost = { block: target, text: '', seen, loading: true };
    target.setAttribute('data-ghost', '');
    target.setAttribute('data-ghost-state', 'loading');
    updatePlus();
    keepCaretComfortable();

    let r;
    try { r = await api.suggest({ title: getTitle(), before, after, avoid: seen }); }
    catch { r = { error: true, code: 'error', message: 'The suggestion couldn’t be fetched.' }; }
    if (ticket !== ghostTicket || !state.ghost || state.ghost.block !== target) return;   // she moved on while it was thinking

    if (r.error) {
      clearGhost();
      if (r.code === 'no-key' || r.code === 'bad-key') needKey(r.message);
      else toast(r.message, 5000);
      return;
    }
    state.ghost.loading = false;
    state.ghost.text = r.text;
    seen.push(r.text);
    target.removeAttribute('data-ghost-state');
    target.setAttribute('data-ghost', r.text);
    placeGhostHint();
    keepCaretComfortable();
  }

  // While a suggestion is showing: Tab keeps it, Esc drops it, and typing anything else simply carries on.
  el.body.addEventListener('keydown', e => {
    if (!state.ghost) return;
    if (e.key === 'Tab' && !e.shiftKey) {
      e.preventDefault(); e.stopImmediatePropagation();
      acceptGhost();
      return;
    }
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); clearGhost(); return; }
    if (['Shift', 'Meta', 'Control', 'Alt', 'CapsLock'].includes(e.key)) return;
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'j') return;
    clearGhost();
  }, true);
  window.addEventListener('resize', placeGhostHint);

  async function saveKey() {
    const input = $('#ai-key');
    const value = input.value.trim();
    if (!value) return;
    const r = await api.setApiKey(value);
    if (!r.ok) { toast(r.message, 4500); return; }
    input.value = '';
    toast(r.remembered ? (state.info.mac ? 'API key saved in this Mac’s keychain' : 'API key saved in your system keyring') : 'API key set until you quit. It couldn’t be stored on this computer.', r.remembered ? 2600 : 6000);
  }
  $('#ai-key-save').addEventListener('click', saveKey);
  $('#ai-key').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); saveKey(); } });
  $('#ai-key-remove').addEventListener('click', async () => { await api.setApiKey(''); toast('API key removed'); });
  $('#set-model').addEventListener('change', e => change({ aiModel: e.target.value }));

  /* ================= platform wording ================= */

  /**
   * The page is written with Mac shortcut symbols. Everywhere else, rewrite them in place:
   * "⇧⌘H" becomes "Ctrl+Shift+H", and the three shortcuts that differ off the Mac
   * (timer, margins) take the keys the menu actually uses.
   */
  function localizeShortcuts(info) {
    const keys = info.keys || {};
    const show = a => String(a || '').replace(/\bCmd\b/, 'Ctrl');
    const special = {
      '⌥⌘T': show(keys.timer), '⌥⌘←': show(keys.wider), '⌥⌘→': show(keys.narrower),
      '⌃⌘F': 'F11', '⌘+': 'Ctrl+=',
    };
    const named = { '⌫': 'Backspace', '←': 'Left', '→': 'Right', '↩': 'Enter' };
    const word = token => {
      if (special[token]) return special[token];
      const mods = token.match(/^[⌃⌥⇧⌘]+/)[0];
      const key = token.slice(mods.length);
      const parts = [];
      if (/[⌃⌘]/.test(mods)) parts.push('Ctrl');
      if (mods.includes('⌥')) parts.push('Alt');
      if (mods.includes('⇧')) parts.push('Shift');
      if (key) parts.push(named[key] || key);
      return parts.join('+');
    };
    const fix = text => text.replace(/[⌃⌥⇧⌘]+[^\s)<]?/g, word);
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (/[⌃⌥⇧⌘]/.test(n.nodeValue)) n.nodeValue = fix(n.nodeValue);
    }
    for (const node of $$('[title]')) {
      if (/[⌃⌥⇧⌘]/.test(node.title)) node.title = fix(node.title);
    }
  }

  function applyPlatform(info) {
    if (!info) return;
    $('#btn-reveal-backups').textContent = `Show backups in ${info.fileBrowser || 'Finder'}`;
    if (info.mac) return;
    localizeShortcuts(info);
    for (const k of $$('kbd')) if (k.textContent === 'return') k.textContent = 'Enter';
  }

  /* ================= start ================= */

  (async () => {
    document.execCommand('defaultParagraphSeparator', false, 'p');
    const boot = await api.boot();
    state.info = boot.info;
    applyPlatform(boot.info);
    applySettings(boot.settings, boot.info);
    show(boot.doc);
  })();
})();
