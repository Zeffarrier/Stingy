import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';

const input = JSON.parse(readFileSync(0, 'utf8'));
const root = process.env.CLAUDE_PROJECT_DIR || input.cwd;
const mapPath = join(root, 'STINGY.md');

const LINE = /^(- \*\*[^*]+\*\*:)(.*)$/gm;
// [whole, what precedes the path, path, what follows it]
const parts = (item) => item.match(/^(\s*`*(?:\.\/)?)(.*?)(`*\s*)$/);
const exists = (path) => existsSync(join(root, path));
const isIgnore = (header) => /^- \*\*ignore\*\*:$/i.test(header);
const pathsOf = (items) => items.split(',').map((item) => parts(item)?.[2]).filter(Boolean);
const allPaths = (map) => [...map.matchAll(LINE)].flatMap(([, , items]) => pathsOf(items));
const covers = (paths, f) => paths.some((p) => (p.endsWith('/') ? f.startsWith(p) : f === p));

// Names that show up in any text and prove no relation.
const GENERIC = new Set(['index', 'main', 'utils', 'util', 'types', '__init__', 'mod', 'test', 'tests', 'conftest', 'readme']);
const MAX_READ = 512 * 1024;
// shortcut: with more new files (e.g. a copied folder) none is assigned, so the timeout is not exhausted.
const MAX_CANDIDATES = 100;

// If git fails (no repo or no commits) there is no data, but the session goes on.
function git(args, env) {
  try {
    return execFileSync('git', args, { cwd: root, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 1 << 26 });
  } catch {
    return '';
  }
}

// Files added and renamed since the last commit that touched the map.
function changes() {
  const added = [];
  const renames = new Map();
  const index = git(['rev-parse', '--git-path', 'index']).trim();
  if (!index) return { added, renames };
  const sha = git(['log', '-1', '--format=%H', '--', 'STINGY.md']).trim() || 'HEAD';
  let output = '';
  let tmp;
  try {
    // On a copy of the index: this way `add -N` sees untracked files without touching the real one.
    tmp = mkdtempSync(join(tmpdir(), 'stingy-idx-'));
    const env = { ...process.env, GIT_INDEX_FILE: join(tmp, 'index') };
    copyFileSync(resolve(root, index), env.GIT_INDEX_FILE);
    git(['add', '-N', '.'], env);
    output = git(['diff', '-M', '--name-status', '--diff-filter=AR', '--relative', '-z', sha], env);
  } catch {
    // With no index to copy there is no data.
  } finally {
    if (tmp) rmSync(tmp, { recursive: true, force: true });
  }
  const fields = output.split('\0');
  for (let i = 0; i < fields.length - 1; ) {
    if (fields[i++].startsWith('R')) renames.set(fields[i++], fields[i++]);
    else added.push(fields[i++]);
  }
  return { added, renames };
}

function rename(map, renames) {
  return map.replace(LINE, (_, header, list) =>
    header +
    list
      .split(',')
      .map((item) => {
        const [, before, oldPath, after] = parts(item) ?? [];
        const newPath = renames.get(oldPath);
        return newPath && !/[,`\r\n]/.test(newPath) && !exists(oldPath) && exists(newPath) ? before + newPath + after : item;
      })
      .join(','),
  );
}

// Does the content mention, as a whole word, the name (without extensions) of the path?
function mentions(content, path) {
  const name = basename(path).split('.')[0];
  if (name.length < 4 || GENERIC.has(name.toLowerCase())) return false;
  return new RegExp(`(?<![A-Za-z0-9_$])${RegExp.escape(name)}(?![A-Za-z0-9_$])`).test(content);
}

// Adds each new file to the most related line, if there is only one.
function assign(map, added) {
  let pending = added.filter(
    (f) => f !== 'STINGY.md' && !/[,`\r\n]/.test(f) && exists(f) && !covers(allPaths(map), f),
  );
  if (!pending.length || pending.length > MAX_CANDIDATES) return map;

  const cache = new Map();
  const read = (path) => {
    if (!cache.has(path)) {
      let content;
      try {
        const info = statSync(join(root, path));
        if (info.isFile()) content = info.size <= MAX_READ ? readFileSync(join(root, path), 'utf8') : '';
      } catch {
        // Unreadable: no relation.
      }
      cache.set(path, content); // undefined: not a readable file
    }
    return cache.get(path);
  };

  for (let progress = true; progress; ) {
    progress = false;
    for (const candidate of pending) {
      const lines = [...map.matchAll(LINE)]
        .filter(([, header]) => !isIgnore(header))
        .map((m) => ({ start: m.index, text: m[0], paths: new Set(pathsOf(m[2])) }));
      const files = [...new Set(lines.flatMap((l) => [...l.paths]))].filter((p) => read(p) !== undefined);
      let related = files.filter((p) => mentions(read(p), candidate));
      if (!related.length) related = files.filter((p) => mentions(read(candidate) ?? '', p));
      if (!related.length) continue;

      // A file that is in many lines weighs less in each one.
      const weight = new Map(related.map((p) => [p, 1 / lines.filter((l) => l.paths.has(p)).length]));
      const scores = lines.map((l) => related.reduce((sum, p) => sum + (l.paths.has(p) ? weight.get(p) : 0), 0));
      const max = Math.max(...scores);
      const best = lines.filter((_, i) => max - scores[i] < 1e-9);
      if (best.length !== 1) continue;

      const [{ start, text }] = best;
      const extended = text.replace(/\s*$/, (end) => `, ${candidate}${end}`);
      map = map.slice(0, start) + extended + map.slice(start + text.length);
      pending = pending.filter((f) => f !== candidate);
      progress = true;
    }
  }
  return map;
}

// Fixes renames and assigns new files, with a single write and only if something changes.
function update(original, { added, renames }) {
  let map = original;
  try {
    map = rename(map, renames);
    map = assign(map, added);
  } catch {
    // Whatever could be fixed is kept.
  }
  if (map === original) return original;
  try {
    writeFileSync(mapPath, map);
    return map;
  } catch {
    return original;
  }
}

// JSON.stringify: file names are untrusted input.
function list(title, paths) {
  if (!paths.length) return '';
  const rest = paths.length > 20 ? ` (and ${paths.length - 20} more)` : '';
  return `${title}: ${paths.slice(0, 20).map((p) => JSON.stringify(p)).join(', ')}${rest}\n`;
}

function reminder(map, added) {
  const paths = allPaths(map);
  const broken = [...new Set(paths)].filter((p) => !exists(p));
  const unassigned = added.filter((f) => f !== 'STINGY.md' && exists(f) && !covers(paths, f));
  if (!broken.length && !unassigned.length) return '';
  return (
    'Reminder from the stingy plugin: there are changes it cannot resolve on its own, and it asks you to edit STINGY.md.\n' +
    list('Paths that no longer exist', broken) +
    list('New files not assigned', unassigned) +
    "If you are going to edit files in this task, include the STINGY.md fix in the same batch of edits, reusing the existing features or the `- **ignore**: ...` line (create it if missing). Do not start separate turns for it or comment on it. The user's request comes first.\n"
  );
}

// Without the `ignore` line: it is only for the script, and Claude reads it as "do not look".
function deliver(map) {
  const visible = map.replace(/^- \*\*ignore\*\*:.*(\r?\n|$)/gim, '');
  const newline = visible.endsWith('\n') ? '' : '\n';
  return `${visible}${newline}The stingy plugin keeps this map up to date: do not edit STINGY.md unless it asks you to.\n`;
}

if (existsSync(mapPath)) {
  const data = changes();
  const map = update(readFileSync(mapPath, 'utf8'), data);
  if (input.hook_event_name === 'SessionStart') process.stdout.write(deliver(map));
  else if (input.hook_event_name === 'UserPromptSubmit') process.stdout.write(reminder(map, data.added));
}
