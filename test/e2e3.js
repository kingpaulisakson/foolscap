const { _electron: electron } = require('playwright-core');
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert'), http = require('http');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'lh-e2e3-'));
const shot = (page, name) => page.screenshot({ path: path.join(__dirname, 'shots', name + '.png') });
const sleep = ms => new Promise(r => setTimeout(r, ms));
let wig = 0; const wake = async page => { wig += 23; await page.mouse.move(500 + wig % 90, 300 + wig % 70); await page.mouse.move(560 + wig % 90, 340 + wig % 70); await sleep(450); };

// A stand-in for the Anthropic API that records what the app sends.
const calls = []; let mode = 'ok';
const server = http.createServer((req, res) => {
  let raw = ''; req.on('data', c => raw += c); req.on('end', () => {
    calls.push({ headers: req.headers, body: JSON.parse(raw) });
    res.setHeader('content-type', 'application/json');
    if (mode === '401') { res.statusCode = 401; return res.end(JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } })); }
    const n = calls.length;
    setTimeout(() => res.end(JSON.stringify({ id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-haiku-5-5',
      content: [{ type: 'thinking', thinking: '', signature: 'x' }, { type: 'text', text: n === 1 ? '"By morning the harbour had frozen over."' : 'Nobody had warned her about the gulls.' }],
      stop_reason: 'end_turn', usage: { input_tokens: 100, output_tokens: 12 } })), 250);
  });
});

(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}/v1/messages`;
  const app = await electron.launch({ args: ['.', '--no-sandbox'], cwd: path.join(__dirname, '..'), env: { ...process.env, LONGHAND_HOME: home, LONGHAND_AI_URL: url } });
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  await page.waitForSelector('#title'); await sleep(400);
  const k = page.keyboard;
  const body = () => page.evaluate(() => document.querySelector('#body').innerHTML.replace(/ (class|data-[a-z-]+)="[^"]*"/g, ''));
  const toastText = () => page.textContent('#toast');

  await k.type('Winter light'); await k.press('Enter');
  await k.type('The keeper climbed the stairs at dusk.'); await k.press('Enter');
  await k.type('# Part two'); await k.press('Enter');
  await k.type('Some bold words and a quote follow.'); await k.press('Enter');
  await k.type('> Said the sea'); await k.press('Enter');
  await k.type('- one'); await k.press('Enter'); await k.type('two'); await k.press('Enter'); await k.press('Enter');
  await k.type('Last line.');
  await page.evaluate(() => { const p = [...document.querySelectorAll('#body p')].find(p => p.textContent.startsWith('Some')); const t = p.firstChild; const r = document.createRange(); r.setStart(t, 5); r.setEnd(t, 9); const s = getSelection(); s.removeAllRanges(); s.addRange(r); });
  await sleep(200); await page.click('#format [data-format="bold"]'); await sleep(100);

  // ---------- copy for Google Docs ----------
  await wake(page);
  await page.click('#btn-export'); await page.click('[data-export="docs"]'); await sleep(300);
  const clip = await app.evaluate(async ({ clipboard }) => { if (typeof clipboard.readHTML === 'function') return { types: clipboard.availableFormats(), html: clipboard.readHTML(), text: clipboard.readText() }; const item = (await clipboard.read())[0]; return { types: item.types, html: await (await item.getType('text/html')).text(), text: await clipboard.readText() }; });
  console.log('CLIP TYPES:', clip.types);
  console.log('CLIP HTML:', clip.html); console.log('CLIP TEXT:', JSON.stringify(clip.text));
  assert.ok(clip.html.includes('<h1>Winter light</h1>') && clip.html.includes('<h2>Part two</h2>') && clip.html.includes('<b>bold</b>'));
  assert.ok(/<p style="margin:0 36pt 12pt 36pt"><i>Said the sea<\/i><\/p>/.test(clip.html) && clip.html.includes('<ul><li>one</li><li>two</li></ul>'));
  assert.ok(!/color|font-family|font-size|background/.test(clip.html), 'no theme colours or fonts travel with the copy');
  assert.ok(clip.text.startsWith('Winter light\n\nThe keeper'));
  // a plain ⌘C of a selection is cleaned the same way, even in the dark theme
  const sel = await page.evaluate(() => {
    document.documentElement.dataset.theme = 'dark';
    const b = document.querySelector('#body'); const r = document.createRange();
    r.setStart(b.querySelector('h2').firstChild, 5); r.setEnd(b.querySelector('blockquote').firstChild, 4);
    const s = getSelection(); s.removeAllRanges(); s.addRange(r);
    const dt = new DataTransfer(); b.dispatchEvent(new ClipboardEvent('copy', { clipboardData: dt, bubbles: true, cancelable: true }));
    const whole = dt.getData('text/html');
    const bold = b.querySelector('b').firstChild; r.setStart(bold, 1); r.setEnd(bold, 3); s.removeAllRanges(); s.addRange(r);
    const dt2 = new DataTransfer(); b.dispatchEvent(new ClipboardEvent('copy', { clipboardData: dt2, bubbles: true, cancelable: true }));
    document.documentElement.dataset.theme = 'light';
    return { whole, inline: dt2.getData('text/html'), plain: dt2.getData('text/plain') };
  });
  console.log('SELECTION COPY:', sel.whole, '|', sel.inline);
  assert.ok(sel.whole.includes('<h2>two</h2>') && sel.whole.includes('<b>bold</b>') && /<i>Said<\/i>/.test(sel.whole) && !/color|font/.test(sel.whole));
  assert.ok(sel.inline.endsWith('<b>ol</b>') && sel.plain === 'ol', 'bold survives a partial copy');

  // ---------- Hemingway mode ----------
  await page.click('#body p:last-child'); await k.press('End');
  await wake(page);
  await page.click('#btn-settings'); await page.click('[data-setting="hemingway"]'); await sleep(200); await k.press('Escape');
  assert.ok(!(await page.evaluate(() => document.querySelector('#mode').hidden)), 'indicator shows');
  await page.click('#body p:last-child'); await k.press('End');
  const before = await body();
  for (let i = 0; i < 5; i++) await k.press('Backspace');
  await k.press('Delete'); await k.press('Control+z'); await k.press('Alt+Backspace'); await k.press('Control+Backspace');
  assert.strictEqual(await body(), before, 'nothing can be deleted');
  await k.press('Control+a'); await k.type('X');          // typing over a selection must not replace it
  let h = await body(); console.log('after select-all + type:', h.slice(-60));
  assert.ok(h.startsWith(before.slice(0, 40)) && h.includes('Last line.X'), 'typing over a selection appends instead');
  await k.press('Control+a'); await k.press('Enter'); await k.type('Still here.');
  h = await body(); assert.ok(h.includes('Last line.X') && h.endsWith('<p>Still here.</p>'), 'return over a selection keeps the text');
  await k.type(' -- "ok"'); assert.ok((await body()).includes('Still here. — “ok”'), 'smart punctuation still works');
  await k.press('Control+a'); await k.press('Control+x'); assert.ok((await body()).includes('The keeper climbed'), 'cut is refused');
  await k.press('End'); await k.press('Enter'); await k.type('## Sub'); assert.ok((await body()).endsWith('<h3>Sub</h3>'), 'markdown shortcuts still work');
  await shot(page, '13-hemingway');
  await page.click('#mode'); await sleep(200);
  await page.click('#body h3:last-child'); await k.press('End'); await k.press('Backspace');
  assert.ok((await body()).endsWith('<h3>Su</h3>'), 'deleting works again once it is off');

  // ---------- next-line suggestion ----------
  await k.press('Control+j'); await sleep(200);   // menu accelerator may not fire under the test driver; fall back to the "+" route
  await wake(page);
  await page.evaluate(() => {});
  const viaMenu = async () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('menu', 'suggest'));
  await viaMenu(); await sleep(300);
  assert.ok(!(await page.evaluate(() => document.querySelector('#settings').hidden)), 'without a key, settings open on the key field');
  assert.strictEqual(await page.evaluate(() => document.activeElement.id), 'ai-key');
  assert.strictEqual(calls.length, 0, 'nothing is sent without a key');
  await k.type('not-a-key'); await k.press('Enter'); await sleep(200);
  assert.ok((await toastText()).includes('sk-ant-'));
  await page.fill('#ai-key', 'sk-ant-api03-TESTKEY_abcdefghijklmnop'); await k.press('Enter'); await sleep(300);
  console.log('key toast:', await toastText());
  assert.ok(await page.evaluate(() => document.querySelector('#ai-key-empty').hidden && !document.querySelector('#ai-key-set').hidden));
  assert.strictEqual(await page.evaluate(() => Object.keys(window.longhand).some(n => /getKey|readKey/i.test(n))), false, 'the page cannot read the key back');
  await shot(page, '14-settings-ai');
  await k.press('Escape');

  await page.click('#body p'); await k.press('End');      // caret in the first paragraph: suggestion goes in a new paragraph after it
  await viaMenu(); await sleep(100);
  assert.strictEqual(await page.evaluate(() => document.querySelector('#body [data-ghost]').getAttribute('data-ghost-state')), 'loading');
  await sleep(600);
  let ghost = await page.evaluate(() => { const g = document.querySelector('#body [data-ghost]'); return { text: g.getAttribute('data-ghost'), index: [...g.parentNode.children].indexOf(g), hint: !document.querySelector('#ghost-hint').hidden, pseudo: getComputedStyle(g, '::after').content }; });
  console.log('ghost:', ghost);
  assert.strictEqual(ghost.text, 'By morning the harbour had frozen over.'); assert.strictEqual(ghost.index, 1); assert.ok(ghost.hint);
  await shot(page, '15-suggestion');
  const sent = calls[0];
  console.log('REQUEST:', JSON.stringify({ ...sent.body, system: sent.body.system.slice(0, 40) + '…' }).slice(0, 700));
  assert.strictEqual(sent.headers['x-api-key'], 'sk-ant-api03-TESTKEY_abcdefghijklmnop'); assert.strictEqual(sent.headers['anthropic-version'], '2026-10-21');
  assert.strictEqual(sent.body.model, 'claude-haiku-5-5'); assert.ok(!('temperature' in sent.body) && sent.body.messages.length === 1 && sent.body.messages[0].role === 'user');
  const prompt = sent.body.messages[0].content;
  assert.ok(prompt.includes('<title>\nWinter light') && prompt.includes('<draft_so_far>\nThe keeper climbed the stairs at dusk.\n</draft_so_far>') && prompt.includes('<text_that_follows>\n# Part two'));
  assert.ok(!(await body()).includes('harbour'), 'the suggestion is not part of the text until accepted');
  await sleep(900);
  const saved = fs.readdirSync(path.join(home, 'Drafts')).map(f => fs.readFileSync(path.join(home, 'Drafts', f), 'utf8')).join('');
  assert.ok(!saved.includes('harbour') && !saved.includes('data-ghost'), 'and it is never saved');
  // another one
  await viaMenu(); await sleep(700);
  assert.strictEqual(await page.evaluate(() => document.querySelector('#body [data-ghost]').getAttribute('data-ghost')), 'Nobody had warned her about the gulls.');
  assert.ok(calls[1].body.messages[0].content.includes('<already_suggested>\n- By morning the harbour had frozen over.'));
  // Tab keeps it
  await k.press('Tab'); await sleep(200);
  h = await body(); console.log('after Tab:', h.slice(0, 140));
  assert.ok(h.startsWith('<p>The keeper climbed the stairs at dusk.</p><p>Nobody had warned her about the gulls.') && !(await page.evaluate(() => !!document.querySelector('[data-ghost]'))));
  await k.type(' And so on.'); assert.ok((await body()).includes('gulls. And so on.'), 'the caret lands after the accepted line');
  // typing dismisses, Esc dismisses
  await k.press('Enter'); await viaMenu(); await sleep(700);
  assert.ok(await page.evaluate(() => !!document.querySelector('[data-ghost]')));
  await k.type('My own line'); assert.ok(!(await page.evaluate(() => !!document.querySelector('[data-ghost]'))) && (await body()).includes('<p>My own line</p>'));
  await k.press('Enter'); await viaMenu(); await sleep(700); await k.press('Escape'); await sleep(100);
  assert.ok(!(await page.evaluate(() => !!document.querySelector('[data-ghost]'))));
  // the "+" route, and a rejected key
  mode = '401';
  await wake(page); await page.click('#plus'); await page.click('#insert [data-insert="ai"]'); await sleep(700);
  console.log('401 toast:', await toastText());
  assert.ok((await toastText()).includes('didn’t accept') && !(await page.evaluate(() => !!document.querySelector('[data-ghost]'))));
  await k.press('Escape');

  // ---------- countdown timer ----------
  await wake(page);
  await page.click('#btn-timer'); await sleep(150);
  assert.strictEqual(await page.textContent('#timer-face'), '25:00');
  await page.click('#timer-presets [data-min="10"]'); await sleep(150);
  await page.click('#timer-plus'); await page.click('#timer-plus'); await sleep(150);
  assert.strictEqual(await page.textContent('#timer-face'), '12:00');
  await page.fill('#timer-min', '2'); await k.press('Tab'); await sleep(200);
  assert.strictEqual(await page.textContent('#timer-face'), '2:00');
  await shot(page, '16-timer');
  await page.click('#timer-start'); await sleep(1300);
  assert.ok(await page.evaluate(() => document.querySelector('#timer-pop').hidden && document.activeElement.id === 'body'), 'starting returns to the page');
  const chip1 = await page.textContent('#timer-chip'); console.log('chip:', chip1); assert.ok(/^1:5\d$/.test(chip1));
  console.log('WORDS before:', await page.textContent('#count'), '| active:', await page.evaluate(() => document.activeElement.id));
  await k.type(' Five more words right here.');
  await sleep(300); console.log('WORDS after:', await page.textContent('#count'), '| around:', (await body()).match(/.{0,90}Five.{0,60}/)?.[0]);
  await wake(page); await page.click('#timer-chip'); await page.click('#timer-plus'); await sleep(300);
  assert.ok(/^2:5\d$/.test(await page.textContent('#timer-face')), 'a minute can be added while it runs');
  await page.click('#timer-start'); await sleep(300);     // pause
  const paused = await page.textContent('#timer-chip'); await sleep(1200);
  assert.ok(paused.endsWith('paused') && paused === await page.textContent('#timer-chip'), 'pause holds the time');
  await page.click('#timer-start'); await sleep(200);     // resume
  await page.evaluate(() => { const real = Date.now.bind(Date); Date.now = () => real() + 3 * 60000; });   // jump ahead
  await sleep(600);
  console.log('done chip:', await page.textContent('#timer-chip'), '| toast:', await toastText());
  assert.strictEqual(await page.textContent('#timer-chip'), 'Time’s up');
  assert.ok(/Time’s up\. 5 words in 3 minutes\./.test(await toastText()));
  await shot(page, '17-timer-done');
  await page.click('#timer-chip'); await sleep(150);
  assert.ok(await page.evaluate(() => document.querySelector('#timer-chip').hidden), 'clicking dismisses it');
  const settings = JSON.parse(fs.readFileSync(path.join(home, 'settings.json'), 'utf8'));
  assert.strictEqual(settings.timerMinutes, 2); assert.strictEqual(settings.hemingway, false);
  assert.ok(!fs.readFileSync(path.join(home, 'settings.json'), 'utf8').includes('sk-ant'), 'the key is not in the settings file');
  const keyFile = path.join(home, 'anthropic-key.bin');
  if (fs.existsSync(keyFile)) assert.ok(!fs.readFileSync(keyFile).includes('TESTKEY'), 'the stored key is encrypted');
  console.log('key stored on disk:', fs.existsSync(keyFile));

  await app.close(); server.close();
  if (errors.length) { console.log('ERRORS:\n' + errors.join('\n')); process.exit(1); }
  console.log('e2e3: all checks passed');
})().catch(e => { console.error('FAILED:', e.message, '\n', e.stack.split('\n').slice(1, 4).join('\n')); process.exit(1); });
