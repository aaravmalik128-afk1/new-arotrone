// Setup dump and the worktree audit, against a throwaway HUB_ROOT and a real git repo with real worktrees.
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hubdump-'));
process.env.HUB_ROOT = root;
fs.mkdirSync(path.join(root, 'keys'), { recursive: true });
fs.writeFileSync(path.join(root, 'keys', 'nvidia.txt'), 'SECRETVALUE');
fs.writeFileSync(path.join(root, 'keys', 'groq.txt'), 'SECRETVALUE');
fs.mkdirSync(path.join(root, 'data', 'hubmem'), { recursive: true });
fs.writeFileSync(path.join(root, 'data', 'hubmem', 'jobs.json'), '[{"id":"1","status":"running"},{"id":"2","status":"done"}]');
fs.writeFileSync(path.join(root, 'data', 'hubmem', 'schedules.json'), '[]');
fs.mkdirSync(path.join(root, 'work', 'backups'), { recursive: true });
fs.writeFileSync(path.join(root, 'work', 'backups', 'hub-2026-01-01T00-00-00.tar.gz'), 'x');

const { tool5 } = await import('../devtools.js');
let pass = 0;
const ok = (c, m) => { assert.ok(c, m); pass++; console.log('  ok', pass, m); };

globalThis.__HUBKEYS = { nvidia: 'SECRETVALUE', groq: 'SECRETVALUE', webtoken: 'SECRETVALUE' };
const dump = await tool5('hub_dump', {});
ok(/node v/.test(dump), 'hub_dump reports the node version');
ok(/provider keys present \(names only\): groq, nvidia, webtoken/.test(dump), 'it lists the in-memory key names and never values');
ok(/loaded in memory/.test(dump), 'and says why the directory is empty');
ok(!dump.includes('SECRETVALUE'), 'no key contents leak into the dump');
ok(/jobs: 2 \(1 running\)/.test(dump), 'it counts jobs and running ones');
ok(/backups: hub-2026-01-01T00-00-00\.tar\.gz/.test(dump), 'it names the last backup');

const repo = path.join(root, 'repo');
fs.mkdirSync(repo);
const git = (...a) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8', stdio: 'pipe' });
git('init', '-q', '-b', 'main');
git('config', 'user.email', 't@t'); git('config', 'user.name', 't');
fs.writeFileSync(path.join(repo, 'a.txt'), 'one');
git('add', '-A'); git('commit', '-qm', 'first');
git('worktree', 'add', '-q', '-b', 'merged-branch', path.join(root, 'wt-merged'));
fs.writeFileSync(path.join(root, 'wt-merged', 'b.txt'), 'two');
execFileSync('git', ['-C', path.join(root, 'wt-merged'), 'add', '-A']);
execFileSync('git', ['-C', path.join(root, 'wt-merged'), 'commit', '-qm', 'second']);
git('merge', '-q', '--ff-only', 'merged-branch');
git('worktree', 'add', '-q', '-b', 'dirty-branch', path.join(root, 'wt-dirty'));
fs.writeFileSync(path.join(root, 'wt-dirty', 'c.txt'), 'uncommitted');

const list = await tool5('worktree_list', { repo });
console.log('LIST:', JSON.stringify(list).slice(0, 300));
ok(/merged: yes/.test(list), 'a merged worktree is reported as merged');
ok(/uncommitted: yes/.test(list), 'the dirty worktree is reported as uncommitted');

const refused = await tool5('worktree_prune', { repo });
ok(/refused: pass confirm=true/.test(refused), 'prune without confirm is refused');
const pruned = await tool5('worktree_prune', { repo, confirm: true });
ok(/pruned 1/.test(pruned), 'only the merged, clean worktree is pruned: ' + pruned.slice(0, 80));
ok(fs.existsSync(path.join(root, 'wt-dirty')), 'the dirty worktree is still there');
const notRepo = await tool5('worktree_list', { repo: path.join(root, 'keys') });
ok(/is not a git repository/.test(notRepo), 'a non-repo path is named, not guessed');
console.log('hubdump:', pass, 'checks passed');
fs.rmSync(root, { recursive: true, force: true });
