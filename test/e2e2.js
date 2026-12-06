const { _electron: electron } = require('playwright-core');
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'lh-e2e2-'));
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'lh-out-'));
const shot = (page, name) => page.screenshot({ path: path.join(__dirname, 'shots', name + '.png') });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const launch = () => electron.launch({ args: ['.', '--no-sandbox'], cwd: path.join(__dirname, '..'), env: { ...process.env, LONGHAND_HOME: home } });
(async () => {
  let app = await launch(); let page = await app.firstWindow();
  const errors = [];
  const watch = p => { p.on('pageerror', e => errors.push('pageerror: ' + e.message)); p.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text()); }); };
  watch(page);
  await page.waitForSelector('#title'); await sleep(400);
  const body = () => page.evaluate(() => document.querySelector('#body').innerHTML.replace(/ class="[^"]*"/g, ''));
  let k = page.keyboard;
  await k.type('Edge cases'); await k.press('Enter');

  // "+" on an empty line
  await sleep(200);
  assert.ok(await page.evaluate(() => document.querySelector('#plus').classList.contains('on')), 'plus shows on empty line');
  await page.click('#plus'); await sleep(150); await shot(page, '11-plus');
  await page.click('#insert [data-insert="blockquote"]'); await sleep(100);
  await k.type('Quoted via plus');
  assert.strictEqual(await body(), '<blockquote>Quoted via plus</blockquote>');
  // return ends the quote; backspace at start of a heading turns it into text
  await k.press('Enter'); await k.type('# Heading'); await k.press('Home'); await k.press('Backspace');
  assert.strictEqual(await body(), '<blockquote>Quoted via plus</blockquote><p>Heading</p>');
  // undo/redo never corrupts
  await k.press('End'); await k.type(' more text');
  for (let i = 0; i < 6; i++) await k.press('Control+z');
  for (let i = 0; i < 6; i++) await k.press('Control+Shift+z');
  await sleep(100);
  const afterUndo = await body(); console.log('after undo/redo:', afterUndo);
  assert.ok(await page.evaluate(() => document.querySelector('#body').children.length >= 1));
  // select all + delete leaves a usable empty line; safety snapshot not needed (short)
  await k.press('Control+a'); await k.press('Backspace'); await sleep(100);
  assert.strictEqual(await body(), '<p><br></p>');
  await k.type('1. first'); await k.press('Enter'); await k.type('second'); await k.press('Tab'); await k.type('!'); await k.press('Enter'); await k.press('Enter'); await k.press('Enter');
  await k.type('Plain again. *star* _under_ [x]');
  console.log('lists:', await body());
  assert.ok(/^<ol><li>first/.test(await body()) && /<p>Plain again/.test(await body()));

  // exports (stub the save dialog in the main process)
  const exportTo = async (fmt) => {
    const file = path.join(out, 'export.' + fmt);
    await app.evaluate(({ dialog }, f) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: f }); }, file);
    await page.mouse.move(400 + Math.random() * 50, 300); await page.mouse.move(470, 360 + Math.random() * 30); await sleep(450);
    await page.click('#btn-export'); await page.click(`[data-export="${fmt}"]`); await sleep(fmt === 'pdf' ? 2500 : 500);
    return fs.readFileSync(file);
  };
  const md = (await exportTo('md')).toString(); console.log('--- MD ---\n' + md);
  assert.ok(md.startsWith('# Edge cases\n\n1. first\n    1. second!') && md.includes('\\*star\\* \\_under\\_ \\[x\\]'));
  const txt = (await exportTo('txt')).toString(); console.log('--- TXT ---\n' + txt);
  assert.ok(txt.startsWith('Edge cases\n\n1. first'));
  const web = (await exportTo('html')).toString();
  assert.ok(web.includes('<h1>Edge cases</h1>') && web.includes('<ol><li>first'));
  const pdf = await exportTo('pdf');
  assert.strictEqual(pdf.slice(0, 5).toString(), '%PDF-'); console.log('pdf bytes:', pdf.length);
  fs.copyFileSync(path.join(out, 'export.pdf'), path.join(__dirname, 'shots', 'export.pdf'));

  // long document: load ~15k words, check typing stays quick, typewriter keeps caret mid-screen
  await page.click('#body p:last-child'); await k.press('End'); await k.press('Enter');
  await page.evaluate(() => {
    const para = '<p>' + 'The quick brown fox jumps over the lazy dog near the quiet harbour wall. '.repeat(8) + '</p>';
    const dt = new DataTransfer(); dt.setData('text/html', para.repeat(140));
    document.querySelector('#body').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  });
  await sleep(600);
  console.log('count:', await page.textContent('#count'));
  await page.mouse.move(300, 300); await page.mouse.move(380, 380); await sleep(400);
  await page.click('#btn-settings'); await page.click('[data-setting="typewriter"]'); await k.press('Escape');
  await page.click('#body p:nth-child(60)'); await k.press('End');
  const t0 = Date.now(); await k.type(' Typing in the middle of a long story should stay smooth.'); const dt = Date.now() - t0;
  await sleep(700);
  const caretY = await page.evaluate(() => getSelection().getRangeAt(0).getClientRects()[0].top / innerHeight);
  console.log('typed 57 chars in', dt, 'ms; caret at', caretY.toFixed(2), 'of window height');
  assert.ok(dt < 4000, 'typing in a long document is responsive'); assert.ok(caretY > 0.3 && caretY < 0.6, 'typewriter mode centres the caret');
  await shot(page, '12-typewriter-long');
  await sleep(1000);
  await app.close();

  // relaunch: same draft comes back; a draft started over 5 minutes ago gets a timed version on the next save
  const draftsDir = path.join(home, 'Drafts'); const f = fs.readdirSync(draftsDir).find(n => n.endsWith('.html'));
  const id = f.replace('.html', '');
  let raw = fs.readFileSync(path.join(draftsDir, f), 'utf8');
  raw = raw.replace(/(longhand:created" content=")[^"]+/, '$1' + new Date(Date.now() - 3600e3).toISOString());
  fs.writeFileSync(path.join(draftsDir, f), raw);
  fs.rmSync(path.join(home, 'Backups', id), { recursive: true, force: true });
  app = await launch(); page = await app.firstWindow(); watch(page); k = page.keyboard;
  await page.waitForSelector('#title'); await sleep(600);
  assert.strictEqual(await page.textContent('#title'), 'Edge cases', 'reopens the last draft');
  assert.strictEqual(await page.evaluate(() => document.activeElement.id), 'body');
  await k.type(' And one more sentence.'); await sleep(1300);
  const versions = fs.readdirSync(path.join(home, 'Backups', id));
  console.log('timed versions:', versions);
  assert.strictEqual(versions.length, 1, 'interval backup happened on save');
  // select-all-delete on a long draft keeps a safety version of the text
  await k.press('Control+a'); await k.press('Backspace'); await sleep(1300);
  const v2 = fs.readdirSync(path.join(home, 'Backups', id)); console.log('after wipe:', v2);
  assert.ok(v2.some(n => /\((\d{4,}) words\)/.test(n)), 'the full text survives a wipe as a version');
  await app.close();
  if (errors.length) { console.log('ERRORS:\n' + errors.join('\n')); process.exit(1); }
  console.log('e2e2: all checks passed');
})().catch(e => { console.error('FAILED:', e.message, '\n', e.stack.split('\n').slice(1, 4).join('\n')); process.exit(1); });
