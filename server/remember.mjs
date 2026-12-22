/* ==========================================================================
   Zero Cost AI Dating — what a companion keeps from what it is told

   `learn` reads one message and returns the plain facts in it, written the way
   the companion would say them back: "you have a dog called Biscuit". No
   language model is involved, so nothing is guessed: a fact is kept only when
   the visitor said it in one of the shapes below, or asked for it to be
   remembered. A `slot` is what the fact is about, so telling a companion about
   a new job replaces the old one.

   Health, beliefs, politics, who somebody is attracted to and money are never
   kept, and nor is any long number. People tell a listener these things in
   passing, and a list of them is not something this site should hold.
   ========================================================================== */

import { plain, check } from './filter.mjs';

const PRIVATE = /\b(?:depress\w*|anxi\w*|bipolar|adhd|autis\w*|therap\w*|medicat\w*|meds|diagnos\w*|cancer|hiv|aids|disease|disorder|illness|pregnan\w*|abortion|miscarr\w*|surgery|hospital|doctor|addict\w*|rehab|sober|drunk|drugs?|weed|cocaine|christian|catholic|muslim|jewish|hindu|buddhist|atheist|god|church|mosque|temple|pray\w*|republican|democrat|conservative|liberal|labour|tory|socialist|communist|trump|vote[ds]?|voting|election|gay|lesbian|bisexual|trans|queer|straight|asexual|debt|salary|bankrupt\w*|loan|mortgage|password|passcode|pin|ssn|social security|bank|credit card|arrest\w*|prison|jail|illegal\w*|visa status)\b|\d{6,}/i;

const JOBS = 'nurse|teacher|doctor|student|engineer|developer|programmer|designer|chef|cook|baker|barista|waiter|waitress|bartender|driver|truck driver|electrician|plumber|carpenter|builder|mechanic|gardener|farmer|writer|artist|musician|singer|actor|actress|dancer|photographer|journalist|editor|lawyer|paralegal|accountant|manager|consultant|analyst|scientist|researcher|librarian|vet|dentist|pharmacist|paramedic|firefighter|police officer|soldier|pilot|flight attendant|sailor|fisherman|hairdresser|barber|cleaner|carer|social worker|psychologist|receptionist|cashier|salesman|salesperson|postman|courier|tailor|architect|translator|tutor|coach|personal trainer|yoga teacher|welder|machinist|data scientist|product manager|project manager|web developer|software engineer|graphic designer|security guard|warehouse worker|retiree|stay[- ]at[- ]home (?:mum|mom|dad|parent)';

/** Where a phrase stops: punctuation, or a word that starts another thought. */
const END = "(?=\\s*(?:$|[.,!?;:()\\n]| (?:and i|and it|and we|and my|but|because|cause|cuz|so|which|who|when|while|though|although|if|lol|haha|btw|too|as well|right now|at the moment|these days|a lot|so much|anyway)\\b))";

const YOURS = { my: 'your', me: 'you', i: 'you', mine: 'yours', myself: 'yourself', "i'm": "you're", "i've": "you've", "i'll": "you'll", "i'd": "you'd", am: 'are', our: 'your', we: 'you', us: 'you' };

/** "my sister hates it when I sing" as the companion would say it back. */
function turned(text) {
  return text.replace(/[A-Za-z']+/g, function (w) { return Object.hasOwn(YOURS, w.toLowerCase()) ? YOURS[w.toLowerCase()] : w; });
}

const tidy = function (s) { return s.replace(/\s+/g, ' ').replace(/^[\s"'.,-]+|[\s"'.,-]+$/g, ''); };
const slug = function (s) { return plain(s).replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').slice(0, 40); };
const named = function (s) { return s.charAt(0).toUpperCase() + s.slice(1); };

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** "tomorrow" means nothing next week, so a day is written as its name. */
function dated(text, now) {
  const on = function (n) { return 'on ' + DAYS[(now.getUTCDay() + n) % 7]; };
  return text.replace(/\btomorrow(?: (?:morning|afternoon|evening|night))?\b/i, on(1)).replace(/\b(?:today|tonight|this (?:morning|afternoon|evening))\b/i, on(0));
}

const NOT_NAMES = new Set(('later back when crazy old maybe sometime soon tomorrow anytime whatever a an the not so just really very here there fine good ok okay great bored tired sad happy lonely sick busy home ' +
  'he she it they we i you him her his hers their who which also hungry sorry sure new back done well alright free single married british american australian canadian irish english french german spanish italian indian chinese japanese korean going having feeling looking trying from in at on and but').split(' '));

function isName(s) {
  return /^[\p{L}][\p{L}'-]{1,19}$/u.test(s) && !NOT_NAMES.has(s.toLowerCase());
}

const PET = 'dog|cat|puppy|kitten|rabbit|bunny|parrot|budgie|hamster|gerbil|guinea pig|horse|pony|tortoise|turtle|lizard|gecko|snake|ferret|chicken|goldfish|fish|bird';
const KIN = 'sister|brother|twin|mum|mom|mother|dad|father|grandma|grandmother|nan|grandad|grandpa|grandfather|aunt|uncle|cousin|son|daughter|niece|nephew|best friend|roommate|flatmate|partner|wife|husband|boyfriend|girlfriend';
const EVENT = 'interview|exam|test|wedding|flight|presentation|meeting|trip|race|marathon|party|audition|driving test|concert|gig|deadline|holiday|vacation|first day';

/**
 * @param {string} text what the visitor typed
 * @param {Date} [now]
 * @returns {{name: string|null, facts: {slot: string, fact: string}[]}}
 */
export function learn(text, now = new Date()) {
  const said = String(text || '').normalize('NFKC').replace(/[\u2018\u2019`]/g, "'").replace(/\s+/g, ' ').trim();
  const facts = [];
  let name = null;
  const keep = function (slot, fact) {
    const whole = tidy(fact);
    if (whole.length < 6 || whole.length > 160 || PRIVATE.test(whole) || check(whole)) return;
    if (facts.length < 3 && !facts.some(function (f) { return f.slot === slot; })) facts.push({ slot: slot.slice(0, 80), fact: whole });
  };
  const find = function (source, flags, then) {
    const m = new RegExp(source, flags).exec(said);
    if (m) then(m);
  };
  // "Do you like my dog Biscuit?" tells it something. "Do I like jazz?" does not.
  const asking = /\?\s*$/.test(said) && /^(?:do|does|did|am|are|is|was|what|who|where|when|why|how|can|could|should|would|will)\b/i.test(said);

  find("\\bmy name(?:'s| is) ([\\p{L}'-]+)", 'iu', function (m) { if (isName(m[1])) name = named(m[1]); });
  if (!name) find("\\b(?:call me|i go by|people call me|everyone calls me) ([\\p{L}'-]+)", 'iu', function (m) { if (isName(m[1])) name = named(m[1]); });
  // "I'm Sam" only on its own, with a capital: "I'm Tired" is a mood.
  if (!name) find("^(?:(?:[Hh]i|[Hh]ey|[Hh]ello|[Hh]iya|[Yy]o)[,!. ]+)?(?:[Ii]'m|[Ii] am|[Ii]t's|[Ii]m) ([A-Z][\\p{L}'-]+)(?: here)?[.!]*$", 'u', function (m) { if (isName(m[1])) name = m[1]; });

  find('\\b(?:remember|do ?n.t forget|dont forget|make a note)(?:,)? (?:this: |that |this, )?((?:my|i|i\'m|i\'ve|we|our)\\b.{4,130}?)[.!]*$', 'i', function (m) {
    if (!/\?/.test(m[1])) keep('said-' + slug(m[1]).slice(0, 30), turned(m[1].charAt(0).toLowerCase() + m[1].slice(1)));
  });

  if (!asking) {
    find('\\bi (?:work as|work for|work at|work in) (.{3,45}?)' + END, 'i', function (m) { keep('job', 'you work ' + m[0].split(' ')[2].toLowerCase() + ' ' + turned(m[1])); });
    find("\\b(?:i'm|i am|im) (an? )((?:\\w+ ){0,2}?(?:" + JOBS + '))\\b(?! at heart)', 'i', function (m) { keep('job', "you're " + m[1].toLowerCase() + m[2].toLowerCase()); });
    find("\\b(?:i'm studying|i am studying|im studying|i study) (.{3,40}?)" + END, 'i', function (m) { keep('study', "you're studying " + turned(m[1])); });
    find("\\b(?:i live|i'm living|i am living|i'm based|i am based) in (.{3,40}?)" + END, 'i', function (m) { keep('home', 'you live in ' + turned(m[1])); });
    find("\\b(?:i'm|i am|i come|im) (?:originally )?from (?!work|the (?:gym|shop|office))(.{3,40}?)" + END, 'i', function (m) { keep('from', "you're from " + turned(m[1])); });
    find("\\b(?:my birthday is|my birthday's) (?:on )?(.{3,25}?)" + END, 'i', function (m) { keep('birthday', 'your birthday is ' + dated(m[1], now)); });
    find('\\bmy favou?rite (.{2,25}?) (?:is|are|has to be|would be) (.{2,45}?)' + END, 'i', function (m) { keep('favourite-' + slug(m[1]), 'your favourite ' + m[1] + ' is ' + turned(m[2])); });
    find("\\b(?:i'm|i am) (vegan|vegetarian)\\b", 'i', function (m) { keep('food', "you're " + m[1].toLowerCase()); });
    find("\\b(?:i'm|i am|i've been|im) learning (?:to |how to )?(.{3,35}?)" + END, 'i', function (m) { keep('learning', turned(m[0].replace(/^(?:i'm|i am|im|i've been)/i, "you're"))); });
    find('\\bi play (?:the )?(?!it|that|with|for)(.{3,30}?)' + END, 'i', function (m) { keep('plays', 'you play ' + turned(m[0].slice(7))); });
    find('\\b(?:i have|i\'ve got|i got|i\'ve|got) (?:a |an |my )((?:\\w+ ){0,2}?(?:' + EVENT + '))((?: (?:on|in|at|next|this|tomorrow|today|tonight|with|to|for)\\b.{0,30}?)?)' + END, 'i', function (m) {
      keep('plan-' + slug(m[1]), 'you have ' + (/^[aeiou]/i.test(m[1]) ? 'an ' : 'a ') + m[1].toLowerCase() + turned(dated(m[2], now)));
    });
    find("\\b(?:i'm|i am|im|we're|we are) (going to|moving to|flying to|travell?ing to|visiting) (?!bed|sleep|work|the gym|be|do|try|go|have|make|get|say|ask|tell|take|start|kill|eat|see if)([\\p{L} ,'-]{3,30}? (?:on|in|next|this|tomorrow|for)\\b.{2,25}?)" + END, 'iu', function (m) {
      keep('trip', "you're " + m[1].toLowerCase() + ' ' + turned(dated(m[2], now)));
    });
  }
  find("\\bmy (" + PET + ")(?:'s name is|,? (?:who )?is (?:called|named)|,? called|,? named) ([\\p{L}'-]+)", 'iu', function (m) { if (isName(m[2])) keep('pet-' + slug(m[2]), 'you have a ' + m[1].toLowerCase() + ' called ' + named(m[2])); });
  find('\\bmy (' + PET + '),? ([A-Z][\\p{Ll}]{1,14})\\b', 'u', function (m) { if (isName(m[2])) keep('pet-' + slug(m[2]), 'you have a ' + m[1] + ' called ' + m[2]); });
  find('\\b(?:i have|i\'ve got|i got|we have|we\'ve got) (a|an|two|three|four|five|six) ((?:\\w+ )?(?:' + PET + ')e?s?)(?:,? (?:called|named) ([\\p{L}\'-]+(?: and [\\p{L}\'-]+)?))?', 'iu', function (m) {
    const called = (m[3] || '').split(' and ').filter(isName).map(named).join(' and ');
    keep('pet-' + slug(called || m[2]), 'you have ' + m[1].toLowerCase() + ' ' + m[2].toLowerCase() + (called ? ' called ' + called : ''));
  });
  find("\\bmy (" + KIN + ")(?:'s name is|,? is (?:called|named)|,? called|,? named) ([\\p{L}'-]+)", 'iu', function (m) { if (isName(m[2])) keep('kin-' + slug(m[1]), 'your ' + m[1].toLowerCase() + ' is called ' + named(m[2])); });
  find('\\bmy (' + KIN + '),? ([A-Z][\\p{Ll}]{1,14})\\b', 'u', function (m) { if (isName(m[2])) keep('kin-' + slug(m[1]), 'your ' + m[1] + ' is called ' + m[2]); });

  if (!asking) {
    find("\\bi (?:really |absolutely |just |do |still |also )*(love|adore|enjoy|like|hate|can't stand|cannot stand) (?!you|u\\b|it|that|this|how|when|what|your|him|her|them|talking (?:to|with) you|chatting|to know|to see you|the way|to say|to think)(.{3,45}?)" + END, 'i', function (m) {
      const verb = m[1].toLowerCase();
      keep((/hate|stand/.test(verb) ? 'hates-' : 'likes-') + slug(m[2]), 'you ' + (verb === 'cannot stand' ? "can't stand" : verb) + ' ' + turned(m[2]));
    });
    find("\\b(?:i'm|i am|im) (?:really |very |super |so )?into (?!you|it|that|this)(.{3,40}?)" + END, 'i', function (m) { keep('likes-' + slug(m[1]), "you're into " + turned(m[1])); });
  }
  return { name, facts };
}

const STOP = new Set('the a an you your my i me is are do does did what who whats whos remember about of to in on and have has called name tell know that it this was were with for'.split(' '));

/** Which kept facts a question is about, best first. */
export function matching(text, memories) {
  const words = plain(text).split(/[^\p{L}\p{N}']+/u).filter(function (w) { return w.length > 2 && !STOP.has(w); });
  return memories.map(function (m) {
    const fact = ' ' + plain(m.slot.replace(/-/g, ' ') + ' ' + m.fact) + ' ';
    return { m, n: words.filter(function (w) { return fact.includes(' ' + w) || (w.endsWith('s') && fact.includes(' ' + w.slice(0, -1))); }).length };
  }).filter(function (x) { return x.n > 0; }).sort(function (a, b) { return b.n - a.n; }).map(function (x) { return x.m; });
}
