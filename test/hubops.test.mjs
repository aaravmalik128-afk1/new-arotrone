// Backups and logs are the two things Hermes has that Arow did not: a way to take the hub's own state
// away and put it back, and a way to read the hub's logs from inside a turn. This drives the real tools
// against a throwaway HUB_ROOT.
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hubops-'));
process.env.HUB_ROOT = root;
fs.mkdirSync(path.join(root, 'data', 'hubmem'), { recursive: true });
fs.mkdirSync(path.join(root, 'app', 'skills', 'demo'), { recursive: true });
fs.writeFileSync(path.join(root, 'data', 'hubmem', 'jobs.json'), '[{"id":"1","status":"done"}]');
fs.writeFileSync(path.join(root, 'data', 'hubmem', 'resume.log'), '{"ts":"x","mode":"auto"}\n{"ts":"y","mode":"waiting-for-go-ahead"}\n');
fs.writeFileSync(path.join(root, 'app', 'skills', 'demo', 'SKILL.md'), 'demo');

const { tool5 } = await import('../devtools.js');
let pass = 0;
const ok = (c, m) => { assert.ok(c, m); pass++; console.log('  ok', pass, m); };

const made = await tool5('hub_backup', {});
ok(/^backup made: hub-.*\.tar\.gz/.test(made), 'hub_backup makes a real archive: ' + made.slice(0, 80));
const name = /hub-[^\s]+\.tar\.gz/.exec(made)[0];
ok(fs.existsSync(path.join(root, 'work', 'backups', name)), 'the archive is on disk');
const list = await tool5('hub_backups', {});
ok(list.includes(name), 'hub_backups lists it');

fs.writeFileSync(path.join(root, 'data', 'hubmem', 'jobs.json'), '[{"id":"1","status":"BROKEN"}]');
const noConfirm = await tool5('hub_restore', { backup: name });
ok(/refused: pass confirm=true/.test(noConfirm), 'restore without confirm is refused');
const bad = await tool5('hub_restore', { backup: '../../etc/passwd', confirm: true });
ok(/refused: that is not a backup name/.test(bad), 'a path is not accepted as a backup name');
const restored = await tool5('hub_restore', { backup: name, confirm: true });
ok(/restored/.test(restored), 'restore runs: ' + restored.slice(0, 60));
ok(fs.readFileSync(path.join(root, 'data', 'hubmem', 'jobs.json'), 'utf8').includes('"done"'), 'the restored jobs.json is the backed-up one, not the broken one');
ok(fs.existsSync(path.join(root, 'app', 'skills', 'demo', 'SKILL.md')), 'the skills folder came back too');
const baks = fs.readdirSync(path.join(root, 'data')).filter((n) => n.startsWith('hubmem.bak-'));
ok(baks.length === 1, 'the state it replaced was kept as a .bak');

const logs = await tool5('hub_logs', { which: 'resume', grep: 'go-ahead' });
ok(logs.includes('waiting-for-go-ahead') && logs.includes('1 matching'), 'hub_logs filters: ' + logs.split('\n')[0]);
const badWhich = await tool5('hub_logs', { which: 'nope' });
ok(/which must be one of/.test(badWhich), 'an unknown log is named, not guessed');
console.log('hubops:', pass, 'checks passed');
fs.rmSync(root, { recursive: true, force: true });
