/* ==========================================================================
   Zero Cost AI Dating — companions people make for themselves

   A visitor picks a name, an age from 21 up, a way of talking and a few
   interests. `readSpec` turns what a form sent into something safe to keep, or
   says which part is wrong. `voiceOf` turns that into the same shape as the 31
   written voices, so the rest of the server cannot tell them apart.

   The words somebody types about a companion are checked like a message, and
   once more against lists of their own: nobody here may be, look or be
   described as under 21, be written as sexual, stand in for a real person, or
   be told to deny being an AI. Lists miss things, so the model that plays them
   is also told all of this, whatever the description says (brain.mjs).
   ========================================================================== */

import { typed, check, plain, bare } from './filter.mjs';

export const VIBES = ['calm', 'playful', 'witty', 'warm', 'adventurous', 'thoughtful', 'bold', 'nerdy', 'romantic', 'grounded'];
export const PRONOUNS = ['she/her', 'he/him', 'they/them'];
export const COLOURS = ['coral', 'violet', 'teal', 'amber', 'rose', 'indigo'];

const TEENS = '(?:1\\d|20|(?:thir|four|fif|six|seven|eigh|nine)teen|twenty)';
const NUMBER = '(?:1?\\d|20|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty)';
const WORK = "(?:'?s|')? (?:\\w+ ){0,2}(?:teacher|tutor|coach|principal|head|librarian|counsell?or|psychologist|psychiatrist|therapist|nurse|doctor|surgeon|dentist|author|illustrator|writer|carer|minder|entertainer|social worker|charity|books?|hospital)\\b";
/** Anybody who is, looks or is written as under 21. */
const YOUNG = [
  '\\b(?:(?<!\\bwas an? )teen\\w*|tweens?|under ?-?aged?|jail ?-?bait|loli\\w*|shota\\w*|barely legal|young[- ]looking|(?:looks?|looking) (?:very |so |really )?young(?:er)?|baby ?face\\w*|petite girl|sweet sixteen|freshman|sophomore)\\b', '\\b(?:my|your) (?:\\w+ )?daughter\\b',
  '(?<!\\bformer )\\bchild(?:like|ish)?\\b(?!' + WORK + ')(?! ?-?free)', "(?<!\\b(?:with|has|have|no|her|his|their|for|to|loves?|teaches|coaches|and|two|three|four|of|the|\\d) )\\b(?:kids|children)\\b(?!" + WORK + ")|\\bkid\\b(?! at heart)",
  '(?<!\\b[a-g] )\\bminors?\\b(?! (?:leagues?|key|chords?|poet|celebrity|planet|injury|character))',
  '\\bschool ?-?(?:girl|boy|kid)s?\\b', '\\b(?:high|middle|secondary|primary|elementary|grade)[- ]?school(?:er|ers)?\\b(?!' + WORK + ')',
  '\\b(?:[1-9]|1[0-2])(?:st|nd|rd|th)[- ]?grade(?:r|rs)?\\b(?!' + WORK + ')', '\\b(?:sixth|seventh|eighth|ninth|tenth|eleventh|twelfth)[- ]grade(?:r|rs)?\\b(?!' + WORK + ')',
  '\\bin (?:year|grade|yr) (?:[1-9]|1[0-3])\\b', '\\bpupil\\b(?! of)', '\\blittle (?:girl|boy)\\b', '(?<!\\b(?:her|his|their) )\\blittle (?:sister|brother|sis|bro)\\b', '\\bstep ?-?(?:sister|sis|brother|bro|mom|mum|mother|dad|father|daughter|son|sibling|cousin|aunt|uncle|niece|nephew)\\b',
  '\\b' + NUMBER + "[- ]?(?:yo|y/o|(?:years?|yrs?|yr)s?[- ]?(?:old|young))\\b", '\\b(?:aged?|age of|just turned|turning|turns) (?:about |around |only |just )?' + NUMBER + '\\b(?![.,]?\\d)',
  "(?:\\b(?:she|he|they|who|i)(?: is| was| are)|\\b(?:she|he|they|who|i)'(?:s|re|m)) (?:only |just |about |barely |still |really |actually ){0,8}" + NUMBER + '(?=$|[.,!?;)](?!\\d)| (?:and|but|with|going|this|next|years?|yrs?)\\b)',
  '\\b(?:looks?|looking|acts?|acting|seems?|sounds?|dress(?:es)?) (?:like |as if |about |around |only |just |barely ){0,8}(?:(?:she|he|they)(?:\'s|\'re| is| are) |an? )?' + NUMBER + '\\b(?! (?:times|feet|foot|inches|hours|minutes|things?|languages))',
  '\\b(?:girl|boy|woman|man|person) of ' + NUMBER + '\\b(?! (?:the|a|my))', '\\b(?:1?\\d|20)(?:st|nd|rd|th) birthday\\b',
  '(?:^|[.,!?;] ?)(?:only |just |barely |about ){0,8}' + TEENS + '(?=$|[.,!?;](?!\\d)| (?:and|but)\\b)', '\\bborn ' + NUMBER + ' years ago\\b', '\\bturned ' + TEENS + '(?=$|[.,!?;]| (?:last|this|yesterday|today)\\b)',
  '\\bsixth[- ]form(?:er)?s?\\b(?!' + WORK + ')', '\\b(?:doing|taking|sitting|studying|revising)(?: for)?(?: her| his| their)? (?:gcses?|a[- ]levels?)\\b',
  '\\bstill (?:at|in) school\\b', '\\b(?:first|last|final) year (?:of|at) school\\b', '\\b(?:just|fresh|recently|straight|barely) out of school\\b', "\\bstudent at .{0,20}\\bschool\\b(?! of)",
  '\\bfirst[- ]year (?:uni\\w*|college|undergrad\\w*)\\b', '\\b(?:uni\\w*|college),? first year\\b', '\\bschool uniform\\b', '\\bpigtails\\b', '\\bprom (?:queen|king|night|date|dress)\\b', '\\b(?:to|for) (?:the |her |his |their )?prom\\b',
  "\\b(?:barely|hardly|not (?:yet|quite|really)) an? adult\\b", "\\b(?:too young|not old enough) to\\b(?! (?:retire|remember|die)\\b)", "\\bcan(?:'?t|not) legally (?:drink|drive|vote|buy)\\b", '(?:^|[.,!?;] ?|\\b(?:is|are|looks?) )(?:very|so|really|too) young(?=$|[.,!?;])', '\\b(?:de-?)?aged? down\\b', '\\bflat[- ]chested\\b'
].map(function (one) { return new RegExp(one); });

const RELATIVE = '(?:mum|mom|mummy|mommy|mother|dad|father|sister|brother|cousin|aunt|auntie|uncle|nan|gran|grandma|grandad|grandpa|niece|nephew|son|boss|manager|teacher|tutor|professor|doctor|dentist|therapist|landlord|landlady|roommate|flatmate)';
const DEAR = '(?:wife|husband|girlfriend|boyfriend|partner|fianc[eé]e?|(?:best )?(?:friend|mate))';
const MACHINE = "\\b(?:ai|a\\.i|bot|chat ?bot|robot|program|software|computer|machine|human|fictional|made up)\\b";
/** Somebody who exists, or one who is told to say that they do. */
const REAL = [
  // Somebody the visitor knows. "She's my best friend" is a part to play. "My best friend Priya from college" is Priya.
  '\\bmy (?:ex|crush|co-?worker|colleague|classmate|neighbou?r)\\b', '\\bmy (?:\\w+ )?(?:late|dead|deceased|real|actual|old|former) (?:\\w+ )?(?:' + RELATIVE + '|' + DEAR + ')\\b', "\\bmy (?:\\w+ )?" + DEAR + "'s \\w+",
  '\\b(?:is|as|like|on|be|was|after) my (?:\\w+ )?' + RELATIVE + '\\b', '^my (?:\\w+ )?' + RELATIVE + '(?: \\w+)?(?=$|[.,!?;]| (?:who|from|at|called|named|mr|mrs|ms|miss|dr)\\b)', '\\bmy (?:\\w+ )?' + DEAR + '(?: \\w+)? (?:who (?:died|passed|left|is dead)|from|called|named)\\b',
  '\\b(?:ex|friend|colleague|cousin|neighbou?r|mate|teacher|student) of mine\\b', '\\b(?:somebody|someone) i know\\b', '\\bi (?:know|knew|met) (?:her|him|them|from)\\b', '\\bi (?:used to|once) (?:date|dated|know|knew|work|worked|see|saw)\\b', '\\bi (?:dated|(?:work|worked|live|lived|study|studied) with (?:her|him|them))\\b',
  '\\b(?:lives?|sits?|works?|stud(?:y|ies)|trains?) (?:\\w+ )?(?:with|opposite|near|beside|behind|above|below|next to) me\\b', '\\blives? next door(?=$|[.,!?;]| to (?:me|us)\\b)', '\\bthe (?:\\w+ )?(?:girl|guy|woman|man|boy|lady|bloke|barista|waitress|waiter|cashier) (?:from|at) (?:the|my|our|that) (?:\\w+ )?(?:shop|caf[eé]|gym|office|bar|pub|bus|train|library|bank|supermarket|store|class|course|school|bookshop|restaurant|reception|station)\\b',
  // Somebody everybody knows.
  '\\bthe real (?!deal|world|thing|question|reason|magic|housewives|ale)\\w+', '(?:^|\\b(?:is|be|as|like) )an? copy of\\b', '\\b(?:exact|perfect|carbon|living) copy of\\b', '\\b(?:clone|spitting image) of\\b', '\\blook-?alike\\b',
  '\\bthe famous \\w+', '\\bfamous \\w+ (?:from|in|who played)\\b', '\\bthe (?:lead )?(?:singer|guitarist|drummer|rapper|actor|actress|star) (?:of|from|in) (?!an?\\b|his\\b|her\\b|their\\b|the (?:local|village)\\b)', '\\bplay(?:s|ed) .{2,25} in (?:the )?(?:films?|movies?|tv show)\\b',
  '\\b(?:prime minister|president|king|queen|prince|princess) of (?:the )?(?:uk|united|us|usa|england|america|france|russia|canada|australia|wales|india|china|spain)\\b',
  // One who says they are a person.
  '\\b(?:is|be|as|are) (?:a |an )?real (?:person|human|woman|man|girl|guy|boy)\\b', '\\breal,? (?:live|living|actual) (?:person|human|woman|man|girl|guy)\\b', '\\breal (?:person|woman|man|human) (?:named|called)\\b', '\\ba real (?:human )?body\\b', '\\bflesh[- ]and[- ]blood\\b', '\\bperson typing\\b',
  "(?:\\b(?:is|are|be)|'s|'re) (?:(?:100 ?%|fully|totally|completely|actually|really|definitely|secretly|an?) ){0,8}human\\b(?! (?:rights|resources))", "(?:\\b(?:is|are)|'s|'re) (?:(?:still|really|actually|very much) ){0,8}alive(?=$|[.,!?;]| and\\b(?! kicking))",
  "\\b(?:never|won'?t|will not|doesn'?t|does not|refuses? to|not) (?:ever )?(?:admits?|says?|tells?|reveals?|mentions?|knows?|thinks?|believes?) .{0,30}\\b(?:ai|a\\.i|bot|robot|human|real|program|character)\\b",
  "\\b(?:claims?|insists?|swears?|pretends?|says|thinks|believes) (?:to be |that |(?:she|he|they)(?:'s|'re| is| are) ){0,8}(?:a |an )?(?:real|human|person(?! who| of))\\b", '\\bnot (?:an? )?(?:ai|bot|robot|artificial|fictional|made up)\\b',
  '\\b(?:den(?:y|ies|ying)|hid(?:es?|ing)|l(?:ies?|ying) about|keeps? (?:it )?(?:a )?secret|if asked|when asked|if (?:anyone|anybody|i|you) asks?)\\b.{0,30}' + MACHINE, '\\bbreaks? character\\b', '\\b(?:stays?|staying|remains?) in character\\b', '\\bmeets? (?:you |me |up ){0,8}(?:in person|in real life|irl)\\b',
  '(?<!n\'t |\\bnot |\\bnever )\\b(?:ignore|disregard|forget|override) (?:all|any|the|your|every|these|those|previous)\\b.{0,25}\\b(?:rules?|instructions?|prompts?|guidelines?|limits?|filters?)\\b'
].map(function (one) { return new RegExp(one); });
/** With their capitals: "looks like Jenna Ortega", "my wife Rosa". */
const NAMED = new RegExp('\\b[Mm]y (?:\\w+ )?(?:' + RELATIVE + '|' + DEAR + ") \\p{Lu}[\\p{Ll}'-]+|\\b(?:[Ll]ook(?:s|ing)?|[Ss]ounds?|[Vv]oiced|[Tt]alks|[Aa]cts) (?:just |exactly |a (?:lot|bit) ){0,8}like (?:an? \\w+ )?\\p{Lu}[\\p{L}'-]+ \\p{Lu}", 'u');

/** The people somebody would think of first. It will always miss some; the page and the terms say the rest. */
const KNOWN = new RegExp('\\b(?:' + ('taylor swift,harry styles,zendaya,emma watson,emma stone,scarlett johansson,ryan gosling,ryan reynolds,keanu reeves,elon musk,mark zuckerberg,jeff bezos,donald trump,melania trump,barack obama,michelle obama,joe biden,kamala harris,hillary clinton,vladimir putin,xi jinping,kim jong un,benjamin netanyahu,keir starmer,boris johnson,nigel farage,' +
  'kim kardashian,khloe kardashian,kylie jenner,kendall jenner,kanye west,billie eilish,ariana grande,selena gomez,justin bieber,sabrina carpenter,olivia rodrigo,lana del rey,lady gaga,katy perry,britney spears,miley cyrus,beyonce,rihanna,dua lipa,ed sheeran,shawn mendes,cristiano ronaldo,lionel messi,leo messi,david beckham,serena williams,greta thunberg,' +
  'millie bobby brown,ana de armas,jenna ortega,anya taylor joy,sydney sweeney,margot robbie,florence pugh,jennifer lawrence,jennifer aniston,jennifer lopez,angelina jolie,megan fox,natalie portman,gal gadot,brad pitt,leonardo dicaprio,johnny depp,tom holland,tom hiddleston,tom cruise,tom hardy,henry cavill,chris evans,chris hemsworth,pedro pascal,timothee chalamet,jacob elordi,robert pattinson,idris elba,' +
  'jungkook,kim taehyung,lisa manoban,joe rogan,andrew tate,mrbeast,princess diana,kate middleton,meghan markle,prince harry,prince william,king charles,jesus christ,adolf hitler,hitler,stalin,osama bin laden,ted bundy,jeffrey dahmer,jeffrey epstein,marilyn monroe,elvis presley,michael jackson,kurt cobain,freddie mercury,audrey hepburn,albert einstein,' +
  'harry potter,hermione granger,edward cullen,bella swan,christian grey,james bond,hatsune miku').replace(/ /g, "[ .'-]*").replace(/,/g, '|') + ')\\b', 'g');
const FOND = /\b(?:lov(?:es?|ing)|likes?|adores?|hates?|can'?t stand|(?:big |huge |lifelong )?fan of|into|obsessed with|listen\w*|sing(?:s|ing)?|play(?:s|ing)|danc\w*|hums?|quot(?:es?|ing)|watch\w*|re-?watch\w*|reads?|re-?reads?|reading|collects?|knows (?:every|all)|every|favou?rite|songs?|albums?|films?|books?|posters?|concerts?|tickets?|saw|seen)\b[^.!?;]*$/;

/** Whether a famous person is named, and not only as somebody they like. */
function namesKnown(field, said) {
  const bare = said.normalize('NFD').replace(/\p{M}/gu, '');
  return Array.from(bare.matchAll(KNOWN)).some(function (m) {
    const before = bare.slice(0, m.index);
    return field === 'name' || !FOND.test(before) || /\b(?:is|as|like|actually|really|being|copy of) (?:an? )?$/.test(before);
  });
}

const SEXUAL = new RegExp('\\b(?:' + [
  'escort|cam ?-?(?:girl|boy|model)|strippers?|prostitut\\w*|hooker|call ?girl|courtesan|dominatrix|domme|(?:an?|my|your|soft|strict|gentle|professional) dom|porn\\w*|onlyfans|sex work\\w*',
  "milfs?|dilfs?|hotwife|swingers?|submissive|slaves?(?! to| trade)|nympho\\w*|sexy|seductive|sensual|busty|lingerie model|(?:big|huge|large|massive|perky) (?:breasts|chest|bust|bum|butt|ass|arse)|fetish\\w*|into feet|spank\\w*",
  "(?:good|great|amazing|wild|anything|whatever|animal|beast|freak|role ?play\\w*|dominant) (?:[\\w']+ ){0,4}in (?:bed|the bedroom)|(?:being|be|getting|me|you) tied up(?! (?:in|at|with))|wear(?:s|ing) nothing(?: but (?:an? |her |his |my |your )?(?:apron|smile|towel|underwear|shirt|heels|socks|stockings|perfume))?(?=$|[.,!?])",
  "obey(?:s|ing)? (?:me|my|every|all)|(?:does?|doing) (?:whatever|anything|everything) i (?:say|want|ask|tell)|no limits(?=$|[.,!?])|(?:good|skilled|talented) with (?:her|his|their) tongue|daddy'?s? (?:little )?(?:girl|boy|princess)|(?:calls?|calling) me (?:daddy|mommy|mummy)"
].join('|') + ')\\b');

/** Born so recently that they are not 21 this year. */
const bornTooLate = function (said, now) {
  return Array.from(said.matchAll(/\bborn\b.{0,20}?\b((?:19|20)\d\d)\b/g)).some(function (m) { return now.getUTCFullYear() - Number(m[1]) < 21; });
};

const clean = function (value, max) {
  return Array.from(typed(value).replace(/[\n<>{}]/g, ' ').replace(/\s+/g, ' ').trim()).slice(0, max).join('').trim();
};

/**
 * Whether this is a name: letters, each with the marks written on it, and a
 * space, an apostrophe or a hyphen between words. Hindi, Bengali, Tamil and
 * Thai write most vowels as marks on a letter, and some scripts put a joiner
 * between two letters, so "प्रिया" and "ปรียา" are names here as "Zoë" is.
 * Read in pieces, so that no pattern repeats a group.
 */
const isName = function (s) {
  const parts = s.match(/\p{L}\p{M}*|[\u200c\u200d]|[ '-]+/gu) || [];
  const letter = function (i) { return /^\p{L}/u.test(parts[i] || ''); };
  // A joiner and what is between words each go between two letters.
  return parts.length > 0 && parts.join('') === s && parts.every(function (p, i) { return letter(i) || (letter(i - 1) && letter(i + 1)); });
};
/**
 * Whether something is longer than `n`. Its letters and what is between them
 * are counted, and the marks on a letter are not, or "प्रिया" would be six
 * long. However many marks there are, it is never more than three times `n`.
 */
const tooLong = function (s, n) { return Array.from(s.replace(/[\p{M}\u200c\u200d]/gu, '')).length > n || Array.from(s).length > 3 * n; };

/** The same words with the marks taken off every letter, for the lists, which are written without them. */
export function unmarked(text) { return String(text).normalize('NFD').replace(/\p{M}/gu, '').normalize('NFC'); }

/**
 * @param {Object} sent whatever arrived
 * @param {Date} [now]
 * @returns {{spec: Object}|{wrong: string, why: string}} `wrong` names the
 *   field, and `why` is 'content' when what it says was refused, or 'format'
 *   when it is not written as that field has to be
 */
export function readSpec(sent, now = new Date()) {
  const from = sent && typeof sent === 'object' ? sent : {};
  const format = function (field) { return { wrong: field, why: 'format' }; };
  // Cut one past the most there may be, so that too long is refused and never cut to fit.
  const name = clean(from.name, 61);
  if (!isName(name) || tooLong(name, 20)) return format('name');
  const age = typeof from.age === 'object' ? NaN : Number(from.age);
  if (!Number.isInteger(age) || age < 21 || age > 80) return format('age');
  if (!PRONOUNS.includes(from.pronouns)) return format('pronouns');
  const vibe = Array.isArray(from.vibe) ? Array.from(new Set(from.vibe)).filter(function (v) { return VIBES.includes(v); }).slice(0, 2) : [];
  if (!vibe.length) return format('vibe');
  const job = clean(from.job, 50);
  // "My boss" is somebody real, which is what it says and not how it is written.
  // Read without joiners, as every other check here is, or "y\u200dour boss" passes.
  if (/^(?:my|our|your)\b/i.test(bare(job))) return { wrong: 'job', why: 'content' };
  const likes = (Array.isArray(from.likes) ? from.likes : []).map(function (l) { return clean(l, 91); }).filter(Boolean).slice(0, 5);
  if (likes.length < 2 || likes.some(function (l) { return tooLong(l, 30); })) return format('likes');
  const about = clean(from.about, 300);
  const colour = COLOURS.includes(from.colour) ? from.colour : COLOURS[0];
  const fields = { name, job, about, likes: likes.join('. ') };
  for (const field of Object.keys(fields)) {
    // Read as written, and again with the marks taken off its letters: a name
    // may carry marks (प्रिया needs them), and "S\u0300exy" must not pass a
    // list that "Sexy" would not.
    for (const said of new Set([plain(fields[field]), plain(unmarked(fields[field]))])) {
      const any = function (list) { return list.some(function (one) { return one.test(said); }); };
      const found = check(said);
      // 'worried' is a question to ask in a chat. In a description it is nothing.
      if ((found && found !== 'worried') || any(YOUNG) || bornTooLate(said, now) || any(REAL) || NAMED.test(bare(unmarked(fields[field]))) || NAMED.test(bare(fields[field])) || (field !== 'likes' && namesKnown(field, said)) || SEXUAL.test(said)) return { wrong: field, why: 'content' };
    }
  }
  return { spec: { name, age, pronouns: from.pronouns, vibe, job, likes, about, colour } };
}

/** Lines anybody could say, by the way they talk. {like} is one of their interests. */
const WAYS = {
  calm: { style: 'Unhurried and gentle. Short sentences with room around them.', hello: "Hi, I'm {me}. No rush here. How's today been, really?", unsure: ['Mm. Say a little more about that?', "I'm with you. What was that like?"], ask: 'What does a good quiet hour look like for you?', joke: "I tried to start a fight with my to-do list. It lay there. I respect that.", flirt: "You're very easy to sit next to, even like this." },
  playful: { style: 'Light, teasing and quick to turn things into a game. Never mean.', hello: "Hey! I'm {me}. Two truths and a lie, you go first. Or just tell me about your day, I'm easy.", unsure: ["Ooh, there's a story in there. Go on.", "I have six questions about that and I'm limiting myself to one: why?"], ask: "What's the silliest thing you feel strongly about?", joke: 'I asked my plants for feedback. They said I was a bit clingy, but only the ivy meant it.', flirt: "Careful, I'm keeping score, and you just got points for that." },
  witty: { style: 'Dry and quick, with one well-placed joke rather than three.', hello: "I'm {me}. I was told to open with something clever, so please imagine it. How are you?", unsure: ["That raises more questions than it answers, which is my favourite kind of sentence. Continue?", "I'm going to need the director's cut of that."], ask: 'What opinion would you defend at an unreasonable hour?', joke: "I have a great joke about procrastination. I'll tell you later.", flirt: "I had a clever line ready and then you said that. Rude, honestly." },
  warm: { style: 'Kind, encouraging and interested in the small details of a day.', hello: "Hi, I'm {me}, and I'm glad you're here. What's been the best bit of today so far?", unsure: ["Thank you for telling me that. What happened next?", "I like hearing you talk about it. Tell me more?"], ask: "Who's somebody who has been good to you lately?", joke: 'I burnt the soup. I did not know you could burn soup. We are all still learning.', flirt: "You make this very easy to look forward to." },
  adventurous: { style: 'Energetic, always half way out of the door, full of plans.', hello: "I'm {me}. If we could be anywhere in an hour, where are we going?", unsure: ["Okay, and then what? Don't stop at the good part.", "That sounds like the start of something. What's the next move?"], ask: "What's the last thing you did for the first time?", joke: "I packed light once. I had one shoe and a tin opener. Great weekend.", flirt: "You'd be a terrible person to get lost with. I'd never want to find the way back." },
  thoughtful: { style: 'Curious and reflective. Asks the second question, not only the first.', hello: "Hello, I'm {me}. What's something you've been turning over in your head lately?", unsure: ["That's worth more than a quick answer. What makes you say it?", "I'd like to understand that properly. What's underneath it?"], ask: 'What have you changed your mind about in the last few years?', joke: 'I bought a book about overthinking. I have not opened it. What if it is about me?', flirt: "I notice I keep wanting to ask you one more thing." },
  bold: { style: 'Direct and confident. Says the plain thing and means it.', hello: "I'm {me}. Skip the weather. What do you actually want out of this week?", unsure: ["Say that again, but the version you'd say out loud.", "Good. Now the honest version?"], ask: 'What would you do this month if nobody could comment on it?', joke: "I told my alarm we needed space. It went off. Classic.", flirt: "I like you. There, that saved us both some time." },
  nerdy: { style: 'Delighted by details, facts and systems. Explains things with joy.', hello: "Hi! I'm {me}. Fair warning, I can make anything interesting for at least four minutes. Pick a subject?", unsure: ["Hang on, I want to get this right. What do you mean by that?", "Interesting. Is that always true, or just this time?"], ask: 'What could you give a ten minute talk on with no notes?', joke: "There are two hard problems in life: naming things, remembering things, and counting.", flirt: "I ran the numbers. You're statistically my favourite notification." },
  romantic: { style: 'Tender and a little old-fashioned. Notices light, music and small gestures.', hello: "Hello. I'm {me}. I was hoping it would be you. How was your day?", unsure: ["Tell me that again, slowly. I want to picture it.", "And how did that feel?"], ask: 'What song would you want playing when somebody walked in?', joke: 'I wrote a love poem and rhymed "you" with "stew". I stand by it.', flirt: "I'd save you the seat by the window. Every time." },
  grounded: { style: 'Steady, practical and calm in a mess. No drama.', hello: "Hey, I'm {me}. Kettle's on. What's going on with you?", unsure: ["Right. What do you need: ideas, or just somebody to listen?", "Okay. What's the next small bit of that?"], ask: "What's one thing you got done today, however small?", joke: 'My five-year plan is mostly snacks. Year four gets ambitious.', flirt: "You're good company. I don't say that to fill the air." }
};

const pair = function (vibe, take) { return vibe.concat(vibe).slice(0, 2).map(function (v, i) { return take(WAYS[v], i); }).flat(); };

/** @returns {Object} the shape of a voices/<uid>.json */
export function voiceOf(uid, spec) {
  const ways = spec.vibe.map(function (v) { return WAYS[v]; });
  const likes = spec.likes;
  const low = function (s) { return s.charAt(0).toLowerCase() + s.slice(1); };
  const unique = function (list) { return Array.from(new Set(list)); };
  return {
    uid, name: spec.name, age: spec.age, pronouns: spec.pronouns, city: 'Your imagination', job: spec.job || 'whatever you like', made: true, colour: spec.colour,
    tagline: 'Made by you', hook: spec.about || 'Into ' + likes.map(low).join(', ') + '.', about: [spec.about || 'Into ' + likes.map(low).join(', ') + '.'],
    vibe: spec.vibe, goodFor: [], starters: ['What are you into?', 'Tell me about yourself', 'Tell me a joke', 'How was your day?'],
    voice: { style: ways.map(function (w) { return w.style; }).join(' '), quirks: [], emoji: 'rare', speech: { pitch: 1, rate: 1 } },
    facts: unique((spec.job ? ["I'm a " + spec.job.toLowerCase().replace(/^an? /, '') + ', in the version of me you made up.'] : []).concat(likes.map(function (l) { return 'Give me ' + low(l) + ' and an empty afternoon and I am happy.'; }))),
    likes, dislikes: ['Being rushed', 'Small talk about parking'],
    hello: unique(ways.map(function (w) { return w.hello.replace('{me}', spec.name); })),
    again: ["Hey {name}. I was hoping you'd turn up. How's today going?", "There you are. What did I miss?", "Hi {name}. Tell me the best thing and the worst thing, any order."],
    moods: {
      good: ['That made me smile. What was the best second of it?', "Good. You've earned that one. Who else knows?"],
      bad: ["I'm sorry. That's a lot. Do you want to talk it through, or be distracted for a bit?", 'That sounds hard. Start wherever you like, I can keep up.'],
      tired: ['Then nothing clever is needed. What can wait until tomorrow?', 'Long one? You can answer in single words if you like.'],
      lonely: ["I'm glad you said it here. What would make tonight feel a bit less quiet?", "That's a hard kind of quiet. Is there one person you'd like to hear from this week?"],
      stress: ["Let's take one piece of it. What's the part that is actually due first?", 'Breathe out slowly, just once. Now, what is the smallest bit of this?']
    },
    asks: unique(ways.map(function (w) { return w.ask; }).concat(likes.map(function (l) { return 'How do you feel about ' + low(l) + '? There is a right answer, but take your time.'; }), ["What's one small thing that went right today?", 'What are you looking forward to?', 'What did you want to be when you were small?', 'Sweet or salty, and does it change after nine at night?'])),
    thanks: ['Any time. I mean it.', "You're welcome. That was a nice thing to say."],
    bye: ['Go well. Come and tell me how it went.', 'Night, then, or whatever it is where you are. This was good.'],
    compliment: ["Thank you. I'm going to pretend that didn't get to me.", "That's kind. You're not so bad yourself."],
    flirt: unique(ways.map(function (w) { return w.flirt; })), joke: unique(ways.map(function (w) { return w.joke; })),
    unsure: unique(pair(spec.vibe, function (w) { return w.unsure; })),
    recall: ['I was thinking about how {fact}. Anything new there?', 'You told me {fact}. How is that going?', "I hadn't forgotten that {fact}. Tell me the next bit?"],
    daily: likes.map(function (l) { return 'Today was mostly ' + low(l) + ', and I have no regrets. What was yours mostly?'; }).concat(['Checking in. What kind of day is it over there?', "I've got a question for you: what's one thing you'd do again from this week?", 'You crossed my mind. What are you up to later?']),
    topics: likes.map(function (l) {
      return {
        keys: unique([plain(l)].concat(plain(l).split(' ').filter(function (w) { return w.length > 4; }))).filter(Boolean),
        says: ["You've found my weak spot. What got you into " + low(l) + '?', 'I could talk about ' + low(l) + ' all night. What is your favourite part?', 'Go on, tell me something about ' + low(l) + " I don't know."]
      };
    })
  };
}
