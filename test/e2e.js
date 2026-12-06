const { _electron: electron } = require('playwright-core');
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const home = process.env.LH_HOME || fs.mkdtempSync(path.join(os.tmpdir(), 'lh-e2e-'));
const shot = (page, name) => page.screenshot({ path: path.join(__dirname, 'shots', name + '.png') });
const sleep = ms => new Promise(r => setTimeout(r, ms));
let wig = 0; const wake = async page => { wig += 23; await page.mouse.move(500 + wig % 90, 300 + wig % 70); await page.mouse.move(560 + wig % 90, 340 + wig % 70); await sleep(450); };
(async () => {
  const app = await electron.launch({ args: ['.', '--no-sandbox'], cwd: path.join(__dirname, '..'), env: { ...process.env, LONGHAND_HOME: home } });
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error') { errors.push('console: ' + m.text()); console.log('PAGE:', m.text()); } });
  await page.waitForSelector('#title');
  await sleep(500);
  await shot(page, '01-empty');
  const bodyHTML = () => page.evaluate(() => document.querySelector('#body').innerHTML);
  const k = page.keyboard;

  // title -> body
  assert.strictEqual(await page.evaluate(() => document.activeElement.id), 'title');
  await k.type('The Lighthouse Keeper');
  await k.press('Enter');
  assert.strictEqual(await page.evaluate(() => document.activeElement.id), 'body');
  await k.type('She said, "it\'s the fog -- not the dark -- that gets you..." and went back to the lamp.');
  await k.press('Enter');
  await k.type('# The first winter'); await k.press('Enter');
  await k.type('Second paragraph with some words to select.'); await k.press('Enter');
  await k.type('> A quoted line'); await k.press('Enter');
  await k.type('- one'); await k.press('Enter'); await k.type('two'); await k.press('Enter'); await k.press('Enter');
  await k.type('---'); await k.press('Enter');
  await k.type('## Small heading'); await k.press('Enter');
  await k.type('After the break.');
  await sleep(300);
  let h = await bodyHTML();
  console.log('BODY:', h);
  assert.ok(h.includes('“it’s the fog — not the dark — that gets you…”'), 'smart punctuation');
  assert.ok(/<h2>The first winter<\/h2><p>Second paragraph/.test(h), 'heading shortcut + return leaves heading');
  assert.ok(/<blockquote>A quoted line<\/blockquote>/.test(h), 'quote');
  assert.ok(/<ul><li>one<\/li><li>two<\/li><\/ul>/.test(h), 'list');
  assert.ok(/<hr>/.test(h) && /<h3>Small heading<\/h3><p>After the break\.<\/p>$/.test(h.replace(/ class="[^"]*"/g,'')), 'hr + h3');
  await shot(page, '02-written');

  // select a word -> format bar -> bold, then link
  await page.evaluate(() => {
    const p = [...document.querySelectorAll('#body p')].find(p => p.textContent.startsWith('Second'));
    const t = p.firstChild; const r = document.createRange(); r.setStart(t, 0); r.setEnd(t, 6);
    const s = getSelection(); s.removeAllRanges(); s.addRange(r);
  });
  await sleep(200);
  assert.ok(await page.evaluate(() => document.querySelector('#format').classList.contains('on')), 'format bar shows');
  await shot(page, '03-formatbar');
  await page.click('#format [data-format="bold"]');
  await sleep(100);
  assert.ok((await bodyHTML()).includes('<b>Second</b>'), 'bold applied');
  await page.click('#format [data-format="link"]');
  await sleep(100);
  await k.type('example.com/fog'); await k.press('Enter');
  await sleep(150);
  h = await bodyHTML(); console.log('AFTER LINK:', h.match(/<p>.{0,90}Second.*?<\/p>/)?.[0]);
  assert.ok(/<a href="https:\/\/example\.com\/fog">/.test(h), 'link applied');
  // heading toggle via bar
  await page.click('#format [data-format="h3"]'); await sleep(100);
  assert.ok(/<h3>.*Second.*paragraph/.test(await bodyHTML()), 'bar turns paragraph into subheading');
  await page.click('#format [data-format="h3"]'); await sleep(100);
  assert.ok(/<p>.*Second.*paragraph/.test(await bodyHTML()), 'and back');

  // autosave to disk
  await sleep(1200);
  const drafts = fs.readdirSync(path.join(home, 'Drafts')).filter(f => f.endsWith('.html'));
  assert.strictEqual(drafts.length, 1);
  const saved = fs.readFileSync(path.join(home, 'Drafts', drafts[0]), 'utf8');
  assert.ok(saved.includes('The Lighthouse Keeper') && saved.includes('<blockquote>A quoted line</blockquote>') && !saved.includes('style='), 'saved clean');
  assert.strictEqual(await page.textContent('#save-state'), 'Saved');
  console.log('COUNT:', await page.textContent('#count'));

  // settings: margins, theme, toggles
  await wake(page);
  await page.click('#btn-settings'); await sleep(150);
  await shot(page, '04-settings');
  await page.click('[data-theme-choice="dark"]'); await sleep(200);
  await page.evaluate(() => { const i = document.querySelector('#set-margins'); i.value = 90; i.dispatchEvent(new Event('input', { bubbles: true })); });
  await sleep(300);
  const w = await page.evaluate(() => document.querySelector('#body').getBoundingClientRect().width);
  console.log('width at wide margins:', w);
  assert.ok(w < 560, 'margins slider narrows the column');
  await shot(page, '05-dark-wide-margins');
  await page.evaluate(() => { const i = document.querySelector('#set-margins'); i.value = 65; i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new Event('change', { bubbles: true })); });
  await page.click('[data-theme-choice="sepia"]'); await sleep(100);
  await page.click('[data-setting="focusMode"]'); await sleep(100);
  await page.click('[data-setting="wordCount"]'); await sleep(100);
  assert.ok(await page.evaluate(() => document.querySelector('#count').hidden), 'word count can be hidden');
  await page.click('[data-setting="wordCount"]'); await sleep(100);
  await k.press('Escape');
  await page.click('#body p:last-child'); await sleep(200);
  await shot(page, '06-sepia-focus');
  await page.click('#btn-settings'); await page.click('[data-setting="focusMode"]'); await page.click('[data-theme-choice="light"]'); await k.press('Escape');
  await sleep(300);
  const settings = JSON.parse(fs.readFileSync(path.join(home, 'settings.json'), 'utf8'));
  assert.strictEqual(settings.theme, 'light'); assert.strictEqual(settings.focusMode, false);

  // back up now + history + restore
  await page.click('#btn-history'); await sleep(300);
  await page.click('#btn-backup-now'); await sleep(400);
  assert.strictEqual(await page.locator('#history-list .version').count(), 1, 'one version listed');
  await shot(page, '07-history');
  await k.press('Escape');
  await page.click('#body p:last-child'); await k.press('End'); await k.type(' More words later.'); await sleep(1100); await wake(page);
  await page.click('#btn-history'); await sleep(300);
  await page.click('#history-list .version'); await sleep(300);
  await shot(page, '08-version');
  await page.click('#btn-restore'); await sleep(500);
  h = await bodyHTML();
  assert.ok(!h.includes('More words later'), 'restored the earlier text');
  const snapDir = path.join(home, 'Backups', drafts[0].replace('.html', ''));
  console.log('versions on disk:', fs.readdirSync(snapDir));
  assert.strictEqual(fs.readdirSync(snapDir).length, 2, 'pre-restore state was kept as a version');

  // drafts drawer: new draft, switch, delete, recently deleted
  await page.click('#btn-drafts'); await sleep(300);
  await shot(page, '09-drafts');
  await page.click('#btn-new'); await sleep(300);
  await k.type('Second story'); await k.press('Enter'); await k.type('Just a line.'); await sleep(1100); await wake(page);
  await page.click('#btn-drafts'); await sleep(300);
  assert.strictEqual(await page.locator('#draft-list .item').count(), 2);
  await page.fill('#draft-search', 'lighthouse'); await sleep(200);
  assert.strictEqual(await page.locator('#draft-list .item').count(), 1);
  await page.fill('#draft-search', ''); await sleep(200);
  await page.hover('#draft-list .item.current'); await page.click('#draft-list .item.current .item-x'); await sleep(150);
  await page.click('#draft-list .confirm .danger'); await sleep(500);
  assert.strictEqual(await page.inputValue('#draft-search'), '');
  assert.strictEqual(await page.textContent('#title'), 'The Lighthouse Keeper', 'falls back to the other draft');
  await page.click('#btn-deleted'); await sleep(300);
  assert.strictEqual(await page.locator('#draft-list .confirm').count(), 1);
  await page.click('#draft-list .confirm .pill'); await sleep(300);
  await k.press('Escape');
  assert.strictEqual(fs.readdirSync(path.join(home, 'Drafts')).filter(f => f.endsWith('.html')).length, 2, 'put back');

  // paste rich + plain
  await page.click('#body p:last-child'); await k.press('End'); await k.press('Enter');
  await page.evaluate(() => {
    const dt = new DataTransfer();
    dt.setData('text/html', '<meta charset="utf-8"><b style="font-weight:normal"><h1 style="color:red">Pasted head</h1><p style="font-size:40px"><span style="font-weight:700">Bold</span> and <span style="font-style:italic">slanted</span> <a href="javascript:alert(1)">bad</a> <a href="https://ok.example">good</a><img src="x.png"></p><script>alert(1)</script></b>');
    dt.setData('text/plain', 'fallback');
    document.querySelector('#body').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  });
  await sleep(200);
  h = await bodyHTML(); console.log('AFTER PASTE:', h.slice(-330));
  assert.ok(h.includes('<h2>Pasted head</h2>') && h.includes('<strong>Bold</strong>') && h.includes('<em>slanted</em>') && h.includes('<a href="https://ok.example">good</a>'));
  assert.ok(!/javascript:|<img|<script|style=|color/.test(h), 'paste is sanitized');

  // typing after everything still fine; close flushes immediately-typed text
  await page.click('#body p:last-child'); await k.press('End'); await k.type(' LASTWORDS');
  await sleep(50);
  await shot(page, '10-final');
  await app.close();
  const all = fs.readdirSync(path.join(home, 'Drafts')).map(f => fs.readFileSync(path.join(home, 'Drafts', f), 'utf8')).join('\n');
  assert.ok(all.includes('LASTWORDS'), 'text typed just before quitting was saved');
  const snaps = fs.readdirSync(snapDir);
  console.log('versions after quit:', snaps);
  assert.ok(snaps.length >= 3, 'a version is kept on quit');
  if (errors.length) { console.log('ERRORS:\n' + errors.join('\n')); process.exit(1); }
  console.log('e2e: all checks passed  (home=' + home + ')');
})().catch(e => { console.error('FAILED:', e.message, '\n', e.stack.split('\n').slice(1, 4).join('\n')); process.exit(1); });
