const assert = require('assert'); const fs = require('fs'); const os = require('os'); const path = require('path');
const { Library, parse, render, textOf } = require('../src/storage');
const MIN = 60000, HOUR = 60*MIN, DAY = 24*HOUR;
let clock = new Date(2026, 10, 10, 9, 0, 0).getTime();
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lh-'));
const lib = new Library(root, { now: () => clock });
const body = n => `<p>${Array.from({length:n},(_,i)=>'word'+i).join(' ')}</p>`;

// round trip incl. awkward characters
const tricky = { id:'20261110-abcd1234', title:'Tom & "Jerry" <3 — notes', html:'<p>a &amp; b &lt;tag&gt; “quoted”</p>\n<hr>\n<blockquote>q</blockquote>', words:5, created:clock, updated:clock };
const rt = parse(render(tricky));
assert.deepStrictEqual({title:rt.title, html:rt.html, words:rt.words, id:rt.id}, {title:tricky.title, html:tricky.html, words:5, id:tricky.id});

// new empty draft is not persisted
const d = lib.createDoc();
assert.strictEqual(lib.saveDoc({ id:d.id, title:'', html:'<p><br></p>', words:0 }), null);
assert.strictEqual(lib.listDocs().length, 0);

// save + list + read
let m = lib.saveDoc({ id:d.id, title:'  First  draft ', html:body(100), words:100, created:d.created });
assert.strictEqual(m.title, 'First draft'); assert.strictEqual(lib.listDocs().length, 1);
assert.strictEqual(lib.readDoc(d.id).html, body(100));
assert.ok(lib.saveDoc({ id:d.id, title:'First draft', html:body(100), words:100 }).unchanged);

// interval snapshots: none before 5 min from creation, one after
assert.strictEqual(lib.maybeSnapshot(d.id, 5*MIN), null);
clock += 6*MIN; lib.saveDoc({ id:d.id, title:'First draft', html:body(120), words:120 });
assert.ok(lib.maybeSnapshot(d.id, 5*MIN)); assert.strictEqual(lib.listSnapshots(d.id).length, 1);
clock += 1*MIN; lib.saveDoc({ id:d.id, title:'First draft', html:body(130), words:130 });
assert.strictEqual(lib.maybeSnapshot(d.id, 5*MIN), null);
// forced snapshot dedupes identical content
assert.ok(lib.snapshot(d.id)); assert.strictEqual(lib.snapshot(d.id), null);
assert.strictEqual(lib.listSnapshots(d.id).length, 2);
assert.strictEqual(lib.listSnapshots(d.id)[0].words, 130);

// shrink guard: wiping most of the text keeps a version of the old text
clock += 1*MIN; lib.saveDoc({ id:d.id, title:'First draft', html:body(200), words:200 });
clock += 10*1000; lib.saveDoc({ id:d.id, title:'First draft', html:'<p>oops</p>', words:1 });
let snaps = lib.listSnapshots(d.id);
assert.strictEqual(snaps[0].words, 200, 'pre-wipe text was backed up');

// restore puts the old text back and backs up the current one first
clock += 1*MIN; const restored = lib.restoreSnapshot(d.id, snaps[0].name);
assert.strictEqual(restored.html, body(200)); assert.strictEqual(lib.readDoc(d.id).html, body(200));
assert.strictEqual(lib.listSnapshots(d.id)[0].words, 1, 'the wiped state is recoverable too');

// pruning: many versions over several days -> all of last 24h + last of each earlier day
const p = lib.createDoc(); 
for (let day = 0; day < 5; day++) for (let i = 0; i < 6; i++) { clock += (day===0&&i===0?0:0) + 4*HOUR; lib.saveDoc({ id:p.id, title:'Novel', html:body(10+day*10+i), words:10+day*10+i }); lib.snapshot(p.id); }
const ps = lib.listSnapshots(p.id);
const recent = ps.filter(s => s.time >= clock - DAY).length;
const olderDays = new Set(ps.filter(s => s.time < clock - DAY).map(s => new Date(s.time).toDateString()));
assert.strictEqual(ps.length, recent + olderDays.size);
assert.ok(recent >= 6 && olderDays.size >= 3, `recent=${recent} olderDays=${olderDays.size}`);
assert.strictEqual(ps[0].words, lib.readDoc(p.id).words);

// delete -> recently deleted -> restore; purge after 30 days
assert.ok(lib.deleteDoc(p.id)); assert.strictEqual(lib.readDoc(p.id), null);
assert.strictEqual(lib.listDeleted()[0].id, p.id);
assert.ok(lib.listSnapshots(p.id).length > 0, 'backups survive deletion');
assert.strictEqual(lib.restoreDeleted(p.id).title, 'Novel');
lib.deleteDoc(p.id); lib.purgeDeleted(); assert.strictEqual(lib.listDeleted().length, 1);
clock += 31*DAY; lib.purgeDeleted(); assert.strictEqual(lib.listDeleted().length, 0);

// settings: validation + persistence
lib.setSettings({ fontSize: 999, theme: 'neon', lineWidth: 800, wordCount: false, bogus: 1 });
const lib2 = new Library(root, { now: () => clock });
assert.strictEqual(lib2.settings.fontSize, 32); assert.strictEqual(lib2.settings.theme, 'auto');
assert.strictEqual(lib2.settings.lineWidth, 800); assert.strictEqual(lib2.settings.wordCount, false); assert.ok(!('bogus' in lib2.settings));

// custom backup folder: existing versions are copied; unreachable folder falls back
const ext = fs.mkdtempSync(path.join(os.tmpdir(), 'lh-ext-'));
const before = lib.listSnapshots(d.id).length;
lib.setBackupDir(ext);
assert.strictEqual(lib.listSnapshots(d.id).length, before);
assert.ok(fs.existsSync(path.join(ext, 'Foolscap Backups', d.id)));
lib.settings.backupDir = '/proc/definitely/not/writable';
lib.saveDoc({ id:d.id, title:'First draft', html:body(300), words:300 }); assert.ok(lib.snapshot(d.id)); assert.ok(lib.backupFallback);

// path traversal is refused
assert.strictEqual(lib.readSnapshot('../../etc', 'x.html'), null); assert.throws(() => lib.listSnapshots('../../etc')); assert.strictEqual(lib.readSnapshot(d.id, '../x.html'), null);
assert.strictEqual(lib.readDoc('../../../etc/passwd'), null);
// no temp files left behind
const leftovers = fs.readdirSync(path.join(root,'Drafts')).filter(f => f.endsWith('.tmp')); assert.strictEqual(leftovers.length, 0);
assert.strictEqual(textOf('<p>a&nbsp;b</p><p>c</p>'), 'a b c');
console.log('storage: all checks passed');
