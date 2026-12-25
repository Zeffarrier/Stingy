import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const SCRIPT = fileURLToPath(new URL('../hooks/stingy.mjs', import.meta.url));
const MAP = '# Where everything is\n\n- **home**: a.js\n';
const TEXT = Array.from({ length: 10 }, (_, i) => `const line${i} = ${i};\n`).join('');

const git = (dir, ...args) =>
  run('git', ['-c', 'user.name=x', '-c', 'user.email=x@example.com', '-c', 'core.autocrlf=false', ...args], { cwd: dir });

async function write(dir, files) {
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), text);
  }
}

async function commit(dir) {
  await git(dir, 'add', '-A');
  await git(dir, 'commit', '-qm', 'x');
}

async function project(t, files, { repo = true } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'stingy-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await write(dir, files);
  if (repo) {
    await git(dir, 'init', '-q');
    await commit(dir);
  }
  return dir;
}

async function hook(dir, event = 'Stop') {
  const env = { ...process.env, CLAUDE_PROJECT_DIR: dir, GIT_CEILING_DIRECTORIES: tmpdir() };
  const promise = run('node', [SCRIPT], { env });
  promise.child.stdin.end(JSON.stringify({ hook_event_name: event, cwd: dir }));
  return (await promise).stdout;
}

const warning = (dir) => hook(dir, 'UserPromptSubmit');
const readMap = (dir) => readFile(join(dir, 'STINGY.md'), 'utf8');
const move = (dir, from, to) => rename(join(dir, from), join(dir, to));

async function indexState(dir) {
  const bytes = await readFile(join(dir, '.git', 'index'));
  const { stdout } = await git(dir, 'ls-files', '-s');
  const status = (await git(dir, '--no-optional-locks', 'status', '--porcelain')).stdout;
  // STINGY.md may change: it is the only thing the hook writes.
  return { bytes, stdout, status: status.split('\n').filter((l) => !l.endsWith('STINGY.md')) };
}

const base = { 'STINGY.md': MAP, 'a.js': TEXT };
const fixed = MAP.replace('a.js', 'c.js');
const FOOTER = 'The stingy plugin keeps this map up to date: do not edit STINGY.md unless it asks you to.\n';

// [name, map, previous files, new files, expected map, unassigned]
const ASSIGNMENTS = [
  ['imported from a file in the map',
    '- **account**: access.js\n- **payments**: billing.js\n',
    { 'access.js': "import './session.js';\n", 'billing.js': 'x\n' }, { 'session.js': 'fresh\n' },
    '- **account**: access.js, session.js\n- **payments**: billing.js\n'],
  ['new test that imports a module in the map',
    '- **account**: access.js\n- **payments**: billing.js\n',
    { 'access.js': 'x\n', 'billing.js': 'x\n' }, { 'billing.test.js': "import './billing.js';\n" },
    '- **account**: access.js\n- **payments**: billing.js, billing.test.js\n'],
  ['tie broken by another related file',
    '- **one**: common.js\n- **two**: common.js, own.js\n',
    { 'common.js': 'fresh\n', 'own.js': 'fresh\n' }, { 'fresh.js': 'x\n' },
    '- **one**: common.js\n- **two**: common.js, own.js, fresh.js\n'],
  ['tie', '- **one**: common.js\n- **two**: common.js\n', { 'common.js': 'fresh\n' }, { 'fresh.js': 'x\n' }, null, 'fresh.js'],
  ['no relation', '- **one**: common.js\n', { 'common.js': 'x\n' }, { 'fresh.js': 'y\n' }, null, 'fresh.js'],
  ['generic name', '- **one**: common.js\n', { 'common.js': 'index\n' }, { 'index.js': 'y\n' }, null, 'index.js'],
  ['partial word', '- **one**: common.js\n', { 'common.js': 'records $record record_2\n' }, { 'record.js': 'y\n' }, null, 'record.js'],
  ['chain of two new files',
    '- **one**: base.js\n', { 'base.js': 'x\n' },
    { 'aaaa.js': 'zzzz\n', 'zzzz.js': 'base\n' },
    '- **one**: base.js, zzzz.js, aaaa.js\n'],
  ['CRLF, backticks and no final newline',
    '# M\r\n\r\n- **one**: `base.js`  \r\n- **two**: other.js',
    { 'base.js': 'first\n', 'other.js': 'second\n' }, { 'first.js': 'x\n', 'second.js': 'x\n' },
    '# M\r\n\r\n- **one**: `base.js`, first.js  \r\n- **two**: other.js, second.js'],
  ['related only in shared',
    '- **one**: base.js\n- **shared**: common.js\n', { 'base.js': 'x\n', 'common.js': 'fresh\n' }, { 'fresh.js': 'x\n' },
    '- **one**: base.js\n- **shared**: common.js, fresh.js\n'],
  ['the ignore line and folders do not relate',
    '- **one**: src/\n- **ignore**: common.js\n', { 'src/base.js': 'fresh\n', 'common.js': 'fresh\n' }, { 'fresh.js': 'x\n' }, null, 'fresh.js'],
];

const assignments = (scenario) =>
  ASSIGNMENTS.map(([name, before, oldFiles, newFiles, after, pending]) =>
    scenario(`assignment: ${name}`, async (t) => {
      const dir = await project(t, { 'STINGY.md': before, ...oldFiles });
      await write(dir, newFiles);
      assert.equal(await hook(dir), '');
      assert.equal(await readMap(dir), after ?? before);
      const text = await warning(dir);
      if (pending) assert.ok(text.includes(`not assigned: "${pending}"`), text);
      else assert.equal(text, '');
    }));

test('stingy', { concurrency: true }, async (t) => {
  const scenario = (name, fn) => t.test(name, fn);
  const renamed = (name, action) =>
    scenario(`rename ${name}: fixes the map silently without touching the index`, async (t) => {
      const dir = await project(t, base);
      await action(dir);
      const before = await indexState(dir);
      assert.equal(await hook(dir), '');
      assert.equal(await readMap(dir), fixed);
      assert.deepEqual(await indexState(dir), before);
      assert.equal(await warning(dir), '');
    });

  await Promise.all([
    renamed('with git mv', (dir) => git(dir, 'mv', 'a.js', 'c.js')),
    renamed('with mv without add', (dir) => move(dir, 'a.js', 'c.js')),
    renamed('with mv and an edit', async (dir) => {
      await move(dir, 'a.js', 'c.js');
      await write(dir, { 'c.js': `${TEXT}// change\n` });
    }),
    scenario('no map: silence', async (t) => {
      const dir = await project(t, { 'a.js': TEXT });
      for (const event of ['SessionStart', 'UserPromptSubmit', 'Stop']) assert.equal(await hook(dir, event), '');
    }),
    scenario('SessionStart delivers the map', async (t) => {
      const dir = await project(t, base);
      assert.equal(await hook(dir, 'SessionStart'), MAP + FOOTER);
    }),
    scenario('SessionStart delivers the fixed map', async (t) => {
      const dir = await project(t, base);
      await move(dir, 'a.js', 'c.js');
      assert.equal(await hook(dir, 'SessionStart'), fixed + FOOTER);
      assert.equal(await readMap(dir), fixed);
    }),
    scenario('UserPromptSubmit fixes renames', async (t) => {
      const dir = await project(t, base);
      await move(dir, 'a.js', 'c.js');
      assert.equal(await warning(dir), '');
      assert.equal(await readMap(dir), fixed);
    }),
    scenario('keeps the rest byte for byte and leaves alone paths that contain it', async (t) => {
      const original = '# Map a.js\r\n\r\nAbout a.js.\r\n- **one**:  `a.js` , a.js.map,src/a.js\r\n- **two**: ./a.js,`src/a.js`  \r\n';
      const dir = await project(t, { 'STINGY.md': original, 'a.js': TEXT, 'a.js.map': 'm\n', 'src/a.js': 's\n' });
      await move(dir, 'a.js', 'c.js');
      assert.equal(await hook(dir), '');
      assert.equal(await readMap(dir), original.replace('`a.js` ,', '`c.js` ,').replace('./a.js', './c.js'));
    }),
    scenario('a name with $& is written literally', async (t) => {
      const dir = await project(t, base);
      await move(dir, 'a.js', 'b$&.js');
      await hook(dir);
      assert.equal(await readMap(dir), MAP.replace('a.js', () => 'b$&.js'));
    }),
    scenario('new name with a comma: not written and reported as broken', async (t) => {
      const dir = await project(t, base);
      await move(dir, 'a.js', 'b,c.js');
      assert.match(await warning(dir), /no longer exist: "a\.js"/);
      assert.equal(await readMap(dir), MAP);
    }),
    scenario('rename of an unmapped file: silence', async (t) => {
      const dir = await project(t, { ...base, 'other.js': 'other\n' });
      await move(dir, 'other.js', 'more.js');
      assert.equal(await warning(dir), '');
      assert.equal(await readMap(dir), MAP);
    }),
    scenario('deleted and new: Stop is silent and UserPromptSubmit warns', async (t) => {
      const dir = await project(t, base);
      await rm(join(dir, 'a.js'));
      await write(dir, { 'b.js': 'something else\n' });
      assert.equal(await hook(dir), '');
      const text = await warning(dir);
      assert.match(text, /^Reminder from the stingy plugin/);
      assert.match(text, /no longer exist: "a\.js"/);
      assert.match(text, /not assigned: "b\.js"/);
    }),
    scenario('new file already committed: warning', async (t) => {
      const dir = await project(t, base);
      await write(dir, { 'b.js': 'two\n' });
      await commit(dir);
      assert.match(await warning(dir), /not assigned: "b\.js"/);
    }),
    scenario('project in a subfolder of a repo', async (t) => {
      const repo = await project(t, { 'app/STINGY.md': MAP, 'app/a.js': TEXT, 'outside.js': 'f\n' });
      const dir = join(repo, 'app');
      await move(dir, 'a.js', 'c.js');
      await write(repo, { 'app/b.js': 'two\n', 'another-outside.js': 'o\n' });
      const before = await readFile(join(repo, '.git', 'index'));
      const text = await warning(dir);
      assert.match(text, /not assigned: "b\.js"\n/);
      assert.doesNotMatch(text, /outside|no longer exist/);
      assert.equal(await readMap(dir), fixed);
      assert.deepEqual(await readFile(join(repo, '.git', 'index')), before);
    }),
    scenario('folder with / and ignore line cover', async (t) => {
      const dir = await project(t, {
        'STINGY.md': '- **home**: src/\n- **ignore**: docs/, notes.txt\n',
        'src/a.js': 'one\n',
        'docs/a.md': 'one\n',
      });
      await write(dir, { 'src/b.js': 'two\n', 'docs/b.md': 'two\n', 'notes.txt': 'n\n' });
      assert.equal(await warning(dir), '');
    }),
    scenario('SessionStart omits the ignore line and does not touch the disk', async (t) => {
      const dir = await project(t, base);
      const cases = [
        ['- **home**: a.js\n- **ignore**: docs/\n- **ignore warnings**: a.js\n', '- **home**: a.js\n- **ignore warnings**: a.js\n'],
        ['# M\r\n\r\n- **Ignore**: docs/\r\n- **home**: a.js\r\n', '# M\r\n\r\n- **home**: a.js\r\n'],
        ['- **home**: a.js\r\n- **IGNORE**: docs/', '- **home**: a.js\r\n'],
        ['- **home**: a.js', '- **home**: a.js\n'],
      ];
      for (const [original, delivered] of cases) {
        await write(dir, { 'STINGY.md': original });
        assert.equal(await hook(dir, 'SessionStart'), delivered + FOOTER);
        assert.equal(await readMap(dir), original);
      }
    }),
    ...assignments(scenario),
    scenario('with nothing new the map is not rewritten', async (t) => {
      const dir = await project(t, base);
      const date = new Date(2000, 0, 1);
      await utimes(join(dir, 'STINGY.md'), date, date);
      for (const event of ['SessionStart', 'UserPromptSubmit', 'Stop']) await hook(dir, event);
      assert.equal((await stat(join(dir, 'STINGY.md'))).mtimeMs, date.getTime());
    }),
    scenario('rename and new file at once', async (t) => {
      const dir = await project(t, base);
      await move(dir, 'a.js', 'account.js');
      await write(dir, { 'session.js': "import './account.js';\n" });
      assert.equal(await hook(dir, 'SessionStart'), '# Where everything is\n\n- **home**: account.js, session.js\n' + FOOTER);
      assert.equal(await readMap(dir), '# Where everything is\n\n- **home**: account.js, session.js\n');
    }),
    scenario('old file not in the map: silence', async (t) => {
      const dir = await project(t, { ...base, 'old.js': 'v\n' });
      assert.equal(await warning(dir), '');
    }),
    scenario('no git: does not fail and detects broken paths', async (t) => {
      const dir = await project(t, base, { repo: false });
      await rm(join(dir, 'a.js'));
      assert.equal(await hook(dir), '');
      assert.match(await warning(dir), /no longer exist: "a\.js"/);
    }),
    scenario('paths with spaces, accents and CRLF', async (t) => {
      const original = '# Map\r\n\r\n- **session**: `my café/sign-in résumé.js`\r\n';
      const dir = await project(t, { 'STINGY.md': original, 'my café/sign-in résumé.js': TEXT });
      await move(dir, 'my café/sign-in résumé.js', 'my café/sign-out résumé.js');
      await write(dir, { 'my café/piñata.js': 'two\n' });
      assert.match(await warning(dir), /not assigned: "my café\/piñata\.js"/);
      assert.equal(await readMap(dir), original.replace('sign-in résumé', 'sign-out résumé'));
    }),
    scenario('list limited to 20', async (t) => {
      const dir = await project(t, base);
      await write(dir, Object.fromEntries(Array.from({ length: 23 }, (_, i) => [`n${i}.js`, 'n\n'])));
      assert.match(await warning(dir), /\(and 3 more\)/);
    }),
  ]);
});
