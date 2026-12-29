#!/usr/bin/env node
/* ==========================================================================
   Zero Cost AI Dating — the service worker's version line

   A browser installs a new service worker only when the bytes of sw.js
   change, so a deploy that changed a precached file and not sw.js left every
   returning visitor's offline copy as it was (38 commits did, before this).
   sw.js carries PRECACHE_VERSION, a hash of every file its CORE and DEMO
   lists name, and this writes it:

     node scripts/build-sw.js           write it
     node scripts/build-sw.js --check   fail if it is out of date

   tests/pwa.test.js works the hash out again on its own and fails when the
   line is out of date. No dependencies, and the same files always give the
   same line.
   ========================================================================== */
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const PUBLIC = path.resolve(__dirname, '..', 'public');
const SW = path.join(PUBLIC, 'sw.js');
const LINE = /^const PRECACHE_VERSION = '[0-9a-f]*';$/m;

/**
 * The paths a list in sw.js names. The lists hold no apostrophes but their
 * quotes, which is how tests/static.test.js reads them too.
 * @param {string} sw the worker's source
 * @param {string} name 'CORE' or 'DEMO'
 * @returns {string[]}
 */
function list(sw, name) {
  const m = new RegExp('const ' + name + ' = \\[([\\s\\S]*?)\\];').exec(sw);
  if (!m) throw new Error('public/sw.js has no ' + name + ' list');
  return (m[1].replace(/^\s*\/\/.*$/gm, '').match(/'[^']+'/g) || []).map(function (q) { return q.slice(1, -1); });
}

/**
 * Twelve hex digits of the SHA-256 of every listed path and its bytes, in the
 * order the lists give them.
 * @param {string} sw the worker's source
 * @returns {string}
 */
function precacheVersion(sw) {
  const hash = crypto.createHash('sha256');
  list(sw, 'CORE').concat(list(sw, 'DEMO')).forEach(function (rel) {
    hash.update(rel + '\0');
    hash.update(fs.readFileSync(path.join(PUBLIC, rel)));
    hash.update('\0');
  });
  return hash.digest('hex').slice(0, 12);
}

module.exports = { list: list, precacheVersion: precacheVersion };

if (require.main === module) {
  const sw = fs.readFileSync(SW, 'utf8');
  if (!LINE.test(sw)) {
    console.error('public/sw.js has no "const PRECACHE_VERSION = \'…\';" line');
    process.exit(1);
  }
  const line = "const PRECACHE_VERSION = '" + precacheVersion(sw) + "';";
  const fresh = sw.replace(LINE, line);
  if (process.argv.indexOf('--check') !== -1) {
    if (fresh !== sw) {
      console.error('public/sw.js PRECACHE_VERSION is out of date.\nRun: node scripts/build-sw.js');
      process.exit(1);
    }
    console.log('public/sw.js PRECACHE_VERSION is up to date.');
  } else if (fresh !== sw) {
    fs.writeFileSync(SW, fresh);
    console.log('Wrote ' + line);
  } else {
    console.log('Nothing had changed.');
  }
}
