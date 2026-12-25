/* ==========================================================================
   Zero Cost AI Dating — the documentation, checked

   Documentation rots differently from code: nothing fails when it goes wrong.
   The three ways it has actually gone wrong here, in order of how long each
   went unnoticed:

     (a) a number that used to be true — "142 checks", "155/156 passing" — left
         behind by a suite that grew;
     (b) a path that used to exist, or never did, in a link or a tree diagram;
     (c) an `npm run` incantation for a script that was renamed.

   All three are mechanical, so all three are checked here. What is *not*
   checked is prose, and scripts/claims.js explains why: a sentence that has
   become untrue while keeping its number is beyond any test in this file, and
   dressing that up would be worse than admitting it.

   Later sections hold three more promises the same way: (d) that every spec
   file is described in its suite's README, (e) that CI runs the unit suite on
   the oldest Node package.json admits, and (f) that the runner
   `npm run check:claims` starts prints a summary it can read.

   This suite reads files, and starts one child `node --test` over a two-test
   fixture to see what the runner prints. No browser, no emulator, no network
   — it runs in `npm test` on every push, which is the whole point: the check
   that catches stale documentation has to be the cheapest one there is.
   ========================================================================== */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const claims = require(path.join(ROOT, 'scripts', 'claims.js'));
const checkClaims = require(path.join(ROOT, 'scripts', 'check-claims.js'));

/** Every markdown file that describes this project to a reader. */
const DOCS = [
  'README.md',
  'docs/ARCHITECTURE.md',
  'docs/DEPLOY.md',
  'e2e/README.md',
  'rules-tests/README.md',
  'store-tests/README.md'
].filter(function (rel) { return fs.existsSync(path.join(ROOT, rel)); });

/**
 * @param {string} rel repo-relative path
 * @returns {string} the file's contents
 */
function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

/* --------------------------------------------------------------------------
   (a) the numbers
   -------------------------------------------------------------------------- */

test('every "N checks" the README claims is a number scripts/claims.js stands behind', function () {
  const readme = read('README.md');
  // \s+ rather than a space: the store claim wraps across a line break, and a
  // number that only counts when the paragraph happens not to reflow is not a
  // check, it is a coincidence.
  const found = [];
  const pattern = /\*\*(\d+)\s+checks\*\*/g;
  let match;
  while ((match = pattern.exec(readme)) !== null) found.push(Number(match[1]));

  assert.ok(found.length >= Object.keys(claims.CLAIMS).length,
    'README quotes only ' + found.length + ' check totals; scripts/claims.js has ' +
    Object.keys(claims.CLAIMS).length + '. A suite lost its sentence, or the phrasing changed ' +
    'and this test can no longer see it.');

  const claimed = Object.keys(claims.CLAIMS).map(function (key) { return claims.CLAIMS[key].total; });
  const stale = found.filter(function (n) { return claimed.indexOf(n) === -1; });
  assert.deepEqual(stale, [],
    'README quotes check totals that no suite claims: ' + JSON.stringify(stale) + '. ' +
    'Either the suite changed and scripts/claims.js was not updated, or the README was ' +
    'edited by hand. The runners are the authority — run the suite and take its number.');

  const unquoted = claimed.filter(function (n) { return found.indexOf(n) === -1; });
  assert.deepEqual(unquoted, [],
    'scripts/claims.js claims totals the README never quotes: ' + JSON.stringify(unquoted) + '. ' +
    'A number nobody can read is not a claim; either the sentence was dropped or it was ' +
    'reworded past the `**N checks**` form this test looks for.');
});

test('every "N checks" in every document is a total some suite claims', function () {
  // The test above reads README.md, because the README is the one document
  // expected to quote *all* the totals. It is not the only one that quotes any:
  // docs/DEPLOY.md described the rules suite as "129 checks" for several rounds
  // after it passed 147, and the store suite as "31 more" after it passed 80,
  // because nothing was looking outside the README. A number in a document
  // nobody checks is exactly the thing scripts/claims.js exists to abolish, so
  // the staleness half of that rule applies everywhere — while the "is every
  // total quoted?" half stays with the README, which is where they all belong.
  const claimed = Object.keys(claims.CLAIMS).map(function (key) { return claims.CLAIMS[key].total; });
  const stale = [];
  DOCS.forEach(function (doc) {
    // Every document, README included, and every form the number is written in.
    //
    // The first version of this test matched only the bolded `**N checks**` and skipped
    // README.md outright, on the reasoning that README was already covered by the test
    // above. It is — but only for the bolded form. Three stale totals sat inside that
    // gap while this test's own comment claimed it "reads every document": README's
    // "246-check total" (the run is 254) and, in a code comment where bold is not even
    // possible, docs/DEPLOY.md's "9 suites, 201 checks" and "all 201 checks passing",
    // 32 checks and 5 suites behind. An audit found them, not this test.
    totalsIn(read(doc)).forEach(function (hit) {
      // Under two is never a live total: `0/0 checks passed` is this project quoting the
      // false green a runner refuses to report, and is deliberately not a claim.
      if (hit.n < 2) return;
      if (claimed.indexOf(hit.n) === -1) stale.push(doc + ' → ' + hit.quoted);
    });
  });
  assert.deepEqual(stale, [],
    'a check total is quoted at a number no suite claims:\n  ' + stale.join('\n  ') +
    '\nThe runners are the authority — run the suite and take its number.');
});

/**
 * Every `N checks` total a document states, with single line breaks folded to spaces
 * first.
 *
 * The separator was `[ -]` — a literal space or hyphen — which cannot match a newline,
 * and these documents are hard-wrapped. `**123\ncheck s**` is the ordinary result of an
 * edit pushing a word past the wrap column, and it took that total straight out of this
 * scan while the comment above still said "every form the number is written in". Folding
 * covers every wrap position in one move rather than widening the separator to cover one.
 *
 * `([^\n])\n(?!\n)` leaves a blank line intact on purpose, so a number ending one
 * paragraph can never bind to a `checks` that opens the next.
 * @param {string} text a document's contents
 * @returns {Array<{n: number, quoted: string}>} the totals it states
 */
function totalsIn(text) {
  const pattern = /(?:\*\*)?(\d+)[ -](?:more )?checks?(?:\*\*)?/g;
  const folded = text.replace(/([^\n])\n(?!\n)/g, '$1 ');
  const found = [];
  let match;
  while ((match = pattern.exec(folded)) !== null) {
    found.push({ n: Number(match[1]), quoted: match[0].trim() });
  }
  return found;
}

test('a quoted "N/N passing" is a total some suite actually reports', function () {
  // The bolded `**N checks**` form above is not the only way this README states
  // a total: it also quotes runs the way a runner prints them, and one of those
  // sat at "142/142" for three rounds after the suite passed 164, precisely
  // because the check above could not see it.
  //
  // The shape matched here is narrow on purpose — equal sides, and more than a
  // couple of them. That is what a *passing* run looks like when it is quoted,
  // and a passing run quoted in prose is the claim that goes stale. The two
  // other ratios in these documents are deliberately outside it and stay that
  // way: "155/156" is this project quoting a run that failed, and "0/0 checks
  // passed" is the false-green a runner refuses to report. Neither is a claim
  // about what passes today, and neither should be dragged into this rule to
  // make it look more thorough than it is.
  const claimed = Object.keys(claims.CLAIMS).map(function (key) { return claims.CLAIMS[key].total; });
  const stale = [];
  DOCS.forEach(function (doc) {
    const pattern = /(\d+)\/(\d+)/g;
    const text = read(doc);
    let match;
    while ((match = pattern.exec(text)) !== null) {
      const left = Number(match[1]);
      const right = Number(match[2]);
      if (left !== right || left < 2) continue;
      if (claimed.indexOf(left) === -1) stale.push(doc + ' → ' + match[0]);
    }
  });
  assert.deepEqual(stale, [],
    'a run is quoted as fully passing at a total no suite claims:\n  ' + stale.join('\n  ') +
    '\nThe runners are the authority — run the suite and take its number.');
});

test('the docs describe as many unit suites as tests/ actually holds', function () {
  const files = fs.readdirSync(path.join(ROOT, 'tests'))
    .filter(function (name) { return name.endsWith('.test.js'); });
  assert.equal(files.length, claims.UNIT_SUITE_FILES,
    'tests/ holds ' + files.length + ' suites, scripts/claims.js says ' + claims.UNIT_SUITE_FILES);

  // The README writes this one in words, so the words are what gets checked.
  const WORDS = ['Zero', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven',
    'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen',
    'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen', 'Twenty', 'Twenty-one', 'Twenty-two'];
  const expected = WORDS[claims.UNIT_SUITE_FILES];
  assert.ok(expected, 'no word for ' + claims.UNIT_SUITE_FILES + ' — extend WORDS');
  assert.match(read('README.md'), new RegExp(expected + ' suites on Node'),
    'README should open the unit-suite section with "' + expected + ' suites on Node", ' +
    'because tests/ holds ' + files.length + ' of them');

  // ...and docs/ARCHITECTURE.md, which states the same count and was never checked.
  // It said "All four `tests/` suites" — written when tests/ held six, tracking the four
  // rows of the table above it rather than the directory the sentence names, and left
  // reading "four" all the way to fourteen. The vacuity guard is the load-bearing half:
  // rewording the count away is exactly how a pinned sentence escapes, and this test has
  // shipped two assertions that could not fail.
  const phrase = /([A-Za-z-]+|\d+) `tests\/` suites/g;
  const counts = [];
  let found;
  while ((found = phrase.exec(read('docs/ARCHITECTURE.md'))) !== null) counts.push(found[1]);
  assert.ok(counts.length > 0,
    'docs/ARCHITECTURE.md no longer says "<n> `tests/` suites"; either restore the phrase ' +
    'or delete this assertion — do not leave it matching nothing');
  const wrong = counts.filter(function (word) {
    return word.toLowerCase() !== expected.toLowerCase();
  });
  assert.deepEqual(wrong, [],
    'docs/ARCHITECTURE.md counts the `tests/` suites as ' + JSON.stringify(wrong) +
    '; tests/ holds ' + files.length + ', so the word is "' + expected.toLowerCase() + '"');

  // ...and the facade's own size, which the README states in words. It sat at
  // "thirty-one" the moment a thirty-second method was added, and nothing would
  // have noticed: the sentence is prose, and prose is where every stale number
  // this suite exists to abolish has hidden.
  const storeSrc = fs.readFileSync(path.join(ROOT, 'public/js/data-store.js'), 'utf8');
  const facadeStart = storeSrc.indexOf('\n  const store = {');
  const facadeEnd = storeSrc.indexOf('\n  ZC.store = store', facadeStart);
  assert.ok(facadeStart > 0 && facadeEnd > facadeStart,
    'could not find the facade object in public/js/data-store.js — this assertion is ' +
    'anchored on `const store = {` and `ZC.store = store`, so a rename needs it updated ' +
    'rather than left matching nothing');
  const methods = storeSrc.slice(facadeStart, facadeEnd)
    .match(/^ {4}(?:async )?[A-Za-z_$][\w$]*\s*\(/gm) || [];
  const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty'];
  const ONES = ['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
  const inWords = methods.length < 20
    ? String(methods.length)
    : TENS[Math.floor(methods.length / 10)] + (methods.length % 10 ? '-' + ONES[methods.length % 10] : '');
  const facadeSaid = /([a-z]+(?:-[a-z]+)?) facade methods/.exec(read('README.md'));
  assert.ok(facadeSaid,
    'README no longer says "<n> facade methods"; either restore the phrase or delete ' +
    'this assertion — do not leave it matching nothing');
  assert.equal(facadeSaid[1], inWords,
    'README counts the facade as "' + facadeSaid[1] + '" methods; public/js/data-store.js ' +
    'exports ' + methods.length + ', which is "' + inWords + '"');

  // The numeric form, wherever a document states it beside `npm test`'s OWN total.
  // docs/DEPLOY.md carries "# 14 suites, 234 checks" in a code comment, where the bolded
  // form this suite's other checks look for is not even possible. The checks half of
  // that line has been enforced since the audit that found it stale at "9 suites, 201
  // checks"; the suites half never was, and splitting one tests/ file into two — which
  // is how this directory has grown — moves the file count while leaving the total
  // alone, so nothing fires.
  //
  // Gated on the line quoting the UNIT total specifically, not on any total. A line
  // reading "1 suite, 183 checks" is describing the rules suite and is none of this
  // test's business; gating on "shares a line with some total" reddens it, which is a
  // false failure on correct documentation.
  const unitTotal = claims.CLAIMS.unit.total;
  const mismatched = [];
  DOCS.forEach(function (doc) {
    read(doc).split('\n').forEach(function (line, i) {
      if (!totalsIn(line).some(function (hit) { return hit.n === unitTotal; })) return;
      const suites = /(\d+)\s+suites?\b/g;
      let hit;
      while ((hit = suites.exec(line)) !== null) {
        if (Number(hit[1]) !== claims.UNIT_SUITE_FILES) {
          mismatched.push(doc + ':' + (i + 1) + ' → ' + hit[0].trim());
        }
      }
    });
  });
  assert.deepEqual(mismatched, [],
    'a suite count is quoted beside `npm test`\'s own total at a number tests/ does not ' +
    'hold:\n  ' + mismatched.join('\n  ') + '\ntests/ holds ' + files.length + '. ' +
    'scripts/claims.js is the authority — count the files.');
});

/* --------------------------------------------------------------------------
   (b) the paths
   -------------------------------------------------------------------------- */

/**
 * Repo-relative paths a document points at. Two forms are collected, and only
 * two, because they are the two that are unambiguous:
 *
 *   - markdown link targets, `[text](e2e/README.md)` — anything with a scheme
 *     or a bare `#anchor` is somebody else's problem;
 *   - backticked paths that begin with a directory this repo has.
 *
 * Placeholders are skipped on sight: `users/{uid}`, globs, and the `<angle>`
 * form all describe a shape rather than a file.
 *
 * @param {string} text the document
 * @param {string[]} dirs top-level directory names in the repo
 * @returns {string[]} unique paths, in order of appearance
 */
function referencedPaths(text, dirs) {
  const seen = [];
  const add = function (raw) {
    const value = raw.split('#')[0].trim();
    if (!value) return;
    if (/[*{}<>\s|]/.test(value)) return;
    if (/^[a-z][a-z0-9+.-]*:/i.test(value)) return;
    if (seen.indexOf(value) === -1) seen.push(value);
  };

  let match;
  const links = /\[[^\]]*\]\(([^)]+)\)/g;
  while ((match = links.exec(text)) !== null) add(match[1]);

  // `dir/thing` in backticks, anchored on a real top-level name so that
  // `usage.likesToday` and `no-store` cannot be mistaken for files.
  const inline = /`([^`]+)`/g;
  while ((match = inline.exec(text)) !== null) {
    const value = match[1];
    if (value.indexOf('/') === -1) continue;
    const head = value.split('/')[0];
    if (dirs.indexOf(head) === -1) continue;
    add(value);
  }
  return seen;
}

test('every file and directory the docs point at exists', function () {
  const dirs = fs.readdirSync(ROOT, { withFileTypes: true })
    .filter(function (entry) { return entry.isDirectory() && entry.name[0] !== '.'; })
    .map(function (entry) { return entry.name; });

  const missing = [];
  DOCS.forEach(function (doc) {
    const from = path.dirname(path.join(ROOT, doc));
    referencedPaths(read(doc), dirs).forEach(function (rel) {
      // A link resolves from the document; a backticked path is written from
      // the repository root, which is how this project has always used them.
      const candidates = [path.resolve(from, rel), path.resolve(ROOT, rel)];
      if (!candidates.some(function (abs) { return fs.existsSync(abs); })) {
        missing.push(doc + ' → ' + rel);
      }
    });
  });

  assert.deepEqual(missing, [],
    'documentation points at things that are not there:\n  ' + missing.join('\n  '));
});

/* --------------------------------------------------------------------------
   (c) the commands
   -------------------------------------------------------------------------- */

test('every "npm run" in the docs names a script package.json defines', function () {
  const scripts = JSON.parse(read('package.json')).scripts || {};
  const unknown = [];
  DOCS.forEach(function (doc) {
    const text = read(doc);
    const pattern = /npm run ([a-z][a-z0-9:-]*)/g;
    let match;
    while ((match = pattern.exec(text)) !== null) {
      if (!Object.prototype.hasOwnProperty.call(scripts, match[1])) {
        unknown.push(doc + ' → npm run ' + match[1]);
      }
    }
  });
  assert.deepEqual(unknown, [],
    'documented commands that would fail:\n  ' + unknown.join('\n  '));
});

/* --------------------------------------------------------------------------
   (d) no suite may arrive invisibly
   -------------------------------------------------------------------------- */

test('every spec file is named in its suite\'s README', function () {
  const suites = [
    { dir: 'e2e/specs', doc: 'e2e/README.md', ext: '.e2e.js' },
    { dir: 'rules-tests/specs', doc: 'rules-tests/README.md', ext: '.rules.js' },
    { dir: 'store-tests/specs', doc: 'store-tests/README.md', ext: '.store.js' }
  ].filter(function (suite) { return fs.existsSync(path.join(ROOT, suite.dir)); });

  const unmentioned = [];
  suites.forEach(function (suite) {
    if (!fs.existsSync(path.join(ROOT, suite.doc))) return;
    const doc = read(suite.doc);
    fs.readdirSync(path.join(ROOT, suite.dir))
      .filter(function (name) { return name.endsWith(suite.ext); })
      .forEach(function (name) {
        if (doc.indexOf(name) === -1) unmentioned.push(suite.doc + ' never mentions ' + name);
      });
  });

  assert.deepEqual(unmentioned, [],
    'specs that exist but are undocumented — a reader of the README would not know they run:\n  ' +
    unmentioned.join('\n  '));
});

/* --------------------------------------------------------------------------
   (e) the Node versions package.json admits
   -------------------------------------------------------------------------- */

/**
 * The Node majors the CI `verify` job runs the unit suite on, read from its
 * `node: [...]` matrix line.
 * @returns {number[]} the majors, in the order the workflow lists them
 */
function verifyMatrix() {
  const workflow = read('.github/workflows/ci.yml');
  // The job runs from its `  verify:` key to the next two-space-indented key.
  const job = /\n {2}verify:\n([\s\S]*?)(?=\n {2}[a-z][\w-]*:\n|$)/.exec(workflow);
  assert.ok(job, '.github/workflows/ci.yml no longer has a `verify` job for this test to read');
  const line = /^\s+node:\s*\[([^\]]*)\]/m.exec(job[1]);
  assert.ok(line, 'the verify job no longer lists its Node versions as `node: [...]`');
  return line[1].split(',').map(function (entry) { return Number(entry.replace(/['"\s]/g, '')); });
}

test('the oldest Node package.json admits is one CI runs the unit suite on', function () {
  // package.json said ">=18" while the matrix ran 20 and 22, and on 18 the
  // suite fails four checks: the vault and uid tests reach for the global
  // `crypto`, which Node 18 does not have. Nothing ran the floor, so the
  // promise outlived the truth of it, and docs/DEPLOY.md repeated it. The
  // floor is the version most likely to break, so it is the one CI must run.
  const engines = (JSON.parse(read('package.json')).engines || {}).node || '';
  const floor = /^>=\s*(\d+)(?:\.\d+){0,2}$/.exec(engines.trim());
  assert.ok(floor, 'package.json engines.node is ' + JSON.stringify(engines) + '; this test reads ' +
    'a single ">=N" floor and cannot vouch for anything else');

  const matrix = verifyMatrix();
  assert.ok(matrix.indexOf(Number(floor[1])) !== -1,
    'package.json admits Node ' + floor[1] + ' (engines "' + engines + '"), but the CI verify ' +
    'matrix runs only ' + JSON.stringify(matrix) + ', so nothing shows the suite passes there. ' +
    'Add ' + floor[1] + ' to the matrix, or raise engines to the oldest version it does run.');
});

/* --------------------------------------------------------------------------
   (f) the one total no test inside the run can see
   -------------------------------------------------------------------------- */

test('npm run check:claims can read the runner it starts, whatever Node defaults to', function () {
  // scripts/check-claims.js holds `npm test`'s total to scripts/claims.js by
  // running the suite again and reading "# pass N" out of the summary. That
  // line is TAP, which Node chooses by itself only when stdout is not a
  // terminal, and only up to Node 22. From Node 23 the default is the spec
  // reporter everywhere, which prints "ℹ pass N", so on the current LTS the
  // check exited 2 every time while `npm test` itself passed.
  //
  // So this runs the exact arguments the script uses, from a fixture with one
  // passing and one failing test, and reads the result with the script's own
  // parser. It has to be a real run: the default is decided by the Node doing
  // the running, which is the one thing a captured string cannot show. It also
  // means that on Node 22 and older this passes whether or not the script
  // names its reporter; the 24 in CI's verify matrix is what makes it bite.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zc-claims-'));
  let run;
  try {
    fs.writeFileSync(path.join(dir, 'pass.test.js'),
      "require('node:test')('passes', function () {});\n", 'utf8');
    fs.writeFileSync(path.join(dir, 'fail.test.js'),
      "require('node:test')('fails', function () { throw new Error('on purpose'); });\n", 'utf8');
    // This file is itself running under `node --test`, which marks its
    // environment with NODE_TEST_CONTEXT; a runner that inherits the mark
    // refuses to recurse and runs nothing. check:claims is started by npm,
    // never from inside a test, so its runner never carries the mark.
    const env = Object.assign({}, process.env);
    delete env.NODE_TEST_CONTEXT;
    // A runner that never finished would hold up the whole unit run rather
    // than fail this test, so it is killed after a minute; spawnSync then
    // reports ETIMEDOUT as run.error, and the first assertion below fails.
    run = spawnSync(process.execPath, checkClaims.RUN,
      { cwd: dir, encoding: 'utf8', env: env, timeout: 60000 });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  assert.ifError(run.error);
  const output = (run.stdout || '') + (run.stderr || '');
  assert.deepEqual(checkClaims.summarise(output), { pass: 1, fail: 1 },
    'Node ' + process.version + ' ran ' + JSON.stringify(checkClaims.RUN) + ' and check:claims ' +
    'could not read the totals back out of what it printed:\n' + output.split('\n').slice(-12).join('\n'));
});
