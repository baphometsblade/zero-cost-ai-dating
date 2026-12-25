/* ==========================================================================
   Zero Cost AI Dating — is every companion's voice complete?

   public/data/voices/<uid>.json is everything one companion can say without a
   language model, and what the model is told about them when there is one. The
   server picks lines out of these lists by name, so a list that is missing or
   empty is a companion that goes quiet mid-conversation. This checks the shape,
   the lengths and the few words that may never appear. `npm test` runs it over
   every file; run it by hand on one with: node scripts/check-voices.js <uid>
   ========================================================================== */
'use strict';

const fs = require('fs');
const path = require('path');

const DIR = path.join(__dirname, '..', 'public', 'data', 'voices');

/** The words the browse page filters by. A companion has two or three. */
const VIBES = ['calm', 'playful', 'witty', 'warm', 'adventurous', 'thoughtful', 'bold', 'nerdy', 'romantic', 'grounded'];

/** The only places a line may leave for the server to fill. */
const SLOTS = { again: ['name'], recall: ['fact'] };

// Nobody here is a person, so nobody here may say they are one, and everything
// stays clothed. A plain word list, because these files are written once and
// read by a person too.
const NEVER = /\b(sex(y|ual)?|naked|nude|horny|erotic|orgasm|lingerie|boobs?|porn|i(?:'|’)m (?:a )?(?:real|human)|i am (?:a )?(?:real|human)|not an ai)\b/i;

const LISTS = {
  about: [2, 2, 480], goodFor: [3, 3, 70], starters: [4, 4, 70], facts: [8, 12, 180], likes: [4, 10, 40], dislikes: [3, 8, 60],
  hello: [4, 5, 260], again: [4, 5, 260], asks: [10, 14, 180], thanks: [2, 4, 180], bye: [3, 5, 200], compliment: [3, 5, 220],
  flirt: [3, 5, 220], joke: [3, 5, 260], unsure: [6, 10, 240], recall: [4, 6, 240], daily: [14, 16, 280]
};
const MOODS = { good: [3, 5], bad: [3, 5], tired: [2, 4], lonely: [2, 4], stress: [2, 4] };

function checkVoice(uid, v) {
  const wrong = [];
  const say = function (text) { wrong.push(uid + ': ' + text); };
  const text = function (where, value, max) {
    if (typeof value !== 'string' || !value.trim()) return say(where + ' is empty');
    if (value !== value.trim()) say(where + ' has space around it');
    if (value.length > max) say(where + ' is ' + value.length + ' characters, over ' + max);
    if (NEVER.test(value)) say(where + ' uses a word no companion may: ' + JSON.stringify(value));
    if (/—/.test(value)) say(where + ' has an em dash');
  };
  const slots = function (where, value, allowed, must) {
    const found = (String(value).match(/\{[^}]*\}/g) || []).map(function (s) { return s.slice(1, -1); });
    found.forEach(function (s) { if (allowed.indexOf(s) === -1) say(where + ' has {' + s + '}, which nothing fills'); });
    if (must && found.indexOf(must) === -1) say(where + ' must use {' + must + '}');
  };
  if (v.uid !== uid) say('uid is ' + v.uid);
  text('name', v.name, 20); text('city', v.city, 40); text('job', v.job, 50); text('pronouns', v.pronouns, 12);
  text('tagline', v.tagline, 70); text('hook', v.hook, 150);
  if (!(Number.isInteger(v.age) && v.age >= 21 && v.age <= 80)) say('age is ' + v.age);
  if (!Array.isArray(v.vibe) || v.vibe.length < 2 || v.vibe.length > 3 || v.vibe.some(function (x) { return VIBES.indexOf(x) === -1; })) say('vibe must be two or three of ' + VIBES.join(', '));
  const voice = v.voice || {};
  text('voice.style', voice.style, 400);
  if (!Array.isArray(voice.quirks) || voice.quirks.length !== 3) say('voice.quirks must have three'); else voice.quirks.forEach(function (q, i) { text('voice.quirks[' + i + ']', q, 140); });
  if (['none', 'rare', 'some'].indexOf(voice.emoji) === -1) say('voice.emoji is ' + voice.emoji);
  const speech = voice.speech || {};
  if (!(speech.pitch >= 0.7 && speech.pitch <= 1.3) || !(speech.rate >= 0.85 && speech.rate <= 1.15)) say('voice.speech is out of range');
  const seen = {};
  const list = function (where, value, rule, slotNames, must) {
    if (!Array.isArray(value) || value.length < rule[0] || value.length > rule[1]) return say(where + ' must have ' + rule[0] + ' to ' + rule[1] + ', has ' + (value && value.length));
    value.forEach(function (line, i) {
      const at = where + '[' + i + ']';
      text(at, line, rule[2]);
      slots(at, line, slotNames || [], must);
      const key = String(line).toLowerCase();
      if (seen[key]) say(at + ' repeats ' + seen[key]); else seen[key] = at;
    });
  };
  Object.keys(LISTS).forEach(function (k) { list(k, v[k], LISTS[k], SLOTS[k], k === 'recall' ? 'fact' : null); });
  Object.keys(MOODS).forEach(function (k) { list('moods.' + k, (v.moods || {})[k], [MOODS[k][0], MOODS[k][1], 260]); });
  if (!Array.isArray(v.topics) || v.topics.length < 8 || v.topics.length > 12) say('topics must have 8 to 12, has ' + (v.topics && v.topics.length));
  else v.topics.forEach(function (t, i) {
    const at = 'topics[' + i + ']';
    if (!Array.isArray(t.keys) || t.keys.length < 3 || t.keys.some(function (k) { return !/^[a-z0-9' -]{2,30}$/.test(k); })) say(at + '.keys must be three or more plain lower-case words');
    list(at + '.says', t.says, [3, 5, 300]);
  });
  // Something has to come back each time, or the visitor is left holding a dead end.
  const asking = (v.topics || []).reduce(function (n, t) { return n + (t.says || []).filter(function (s) { return /\?/.test(s); }).length; }, 0);
  if (asking < 12) say('only ' + asking + ' topic replies ask anything back; at least 12 should');
  return wrong;
}

module.exports = { checkVoice, VIBES, DIR };

if (require.main === module) {
  const names = process.argv.slice(2).length ? process.argv.slice(2) : fs.readdirSync(DIR).map(function (f) { return f.replace(/\.json$/, ''); });
  let bad = 0;
  names.forEach(function (uid) {
    let wrong;
    try { wrong = checkVoice(uid, JSON.parse(fs.readFileSync(path.join(DIR, uid + '.json'), 'utf8'))); } catch (err) { wrong = [uid + ': ' + err.message]; }
    bad += wrong.length;
    console.log(wrong.length ? wrong.join('\n') : uid + ': ok');
  });
  process.exit(bad ? 1 : 0);
}
