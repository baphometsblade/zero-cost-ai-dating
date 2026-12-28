/* ==========================================================================
   Zero Cost AI Dating — what a companion keeps from what it is told

   `learn` reads one message and returns the plain facts in it, written the way
   the companion would say them back: "you have a dog called Biscuit". No
   language model is involved, so nothing is guessed: a fact is kept only when
   the visitor said it in one of the shapes below, or asked for it to be
   remembered. A `slot` is what the fact is about, so telling a companion about
   a new job replaces the old one.

   Health, beliefs, politics, who somebody is attracted to, money, trouble with
   the law, passwords, addresses and long numbers are left out by the lists
   below. People tell a listener these things in passing, and a list of them is
   not something this site should hold. A list of words misses some, so two
   things do not rest on it: what is kept can be read, changed and deleted from
   the chat it was said in, and `mayRaise` lets a companion bring up only the
   kinds of fact that are safe to bring up.

   A message about a death keeps nothing new. `lost` puts whoever died into the
   past, and only them: when it is not certain who is meant, nothing changes.
   ========================================================================== */

import { TREATS, plain, check } from './filter.mjs';

/* --- what is not kept ------------------------------------------------------ */

/** Tried on a fact, which says "you" of the visitor: "hate your body", "you're ugly". */
const HEALTH = [
  "depress\\w*|antidepress\\w*|anxi\\w*|bipolar|adhd|autis\\w*|asperger\\w*|ptsd|ocd|schizo\\w*|psychosis|psychotic|psychiatr\\w*|psych|shrink|panic (?:attacks?|disorder)|therap\\w*|counsell?(?:or|ing)\\w*|medicat\\w*|meds|antibiotics|diagnos\\w*|cancer|tumou?rs?|chemo\\w*|radiotherapy|oncolog\\w*|biops\\w*|mastectomy|hiv|aids|stis?|stds?|herpes|chlamydia|gonorrh\\w*|syphilis",
  "diseases?|disorders?|illness\\w*|disab\\w*|wheelchair|diabet\\w*|insulin|epilep\\w*|asthma\\w*|arthritis|sclerosis|(?:have|has|had|with|got) ms|crohn\\w*|ibs|pcos|endometrio\\w*|fibro\\w*|lupus|migraines?|dementia|alzheimer\\w*|parkinson\\w*|dialysis|transplant|anorex\\w*|bulimi\\w*|eczema|psoriasis|acne|dyslex\\w*|insomnia|deaf|blind|stammer|stutter|tremor|chronic|sickle cell|covid|blood pressure|allerg\\w*",
  "pregnan\\w*|expecting|ivf|infertil\\w*|fertility|menopaus\\w*|hot flush\\w*|abortions?|miscarr\\w*|still ?born|midwi\\w*|(?:for|having) a baby|the baby|due (?:date|in)|your periods?|on the pill|morning[- ]after|smear",
  "surger(?:y|ies)|operation|hospital\\w*|hospice|clinics?|(?:gum|care) (?:clinic|home)|icu|a&e|(?<!\\ban? )doctors?|specialist|mammograms?|ultrasound|x-?rays?|mri|endoscopy|colonoscopy|(?:test|biopsy|blood) results|(?:a|the) lump|(?:blood|hearing|eye|stress|covid|scan|drug|urine|paternity)(?: \\w+)? tests?|scans?|(?:heart|kidney|liver|lung|bowel|hip|back|knee) (?:attack|failure|condition|problems?|replacement|pain)|(?:bad|dodgy) (?:back|knee|hip|heart)|pacemaker|strokes?|stoma|colostomy|scars?|needles?|inject\\w*|walk again",
  "prozac|sertraline|citalopram|lithium|metformin|warfarin|penicillin|mounjaro|ozempic|wegovy|methadone|\\d+ ?mg|(?:your|on|take|the) (?:pills|tablets)|\\d+ ?(?:stone|kgs?|lbs?)",
  "grief|griev\\w*|bereave\\w*|widow\\w*|mourning|remission|recovery|sobriety|addict\\w*|alcoholi\\w*|(?:aa|na) (?:meeting|group)|in (?:aa|na)|aa|support group|overdos\\w*|rehab|detox|relaps\\w*|in recovery|sober|(?:days?|weeks?|months?|years?) (?:clean|sober)|drunk|drinking|smok\\w+|drugs?|weed|pot|coke|cocaine|heroin|ket(?:amine)?|mdma|getting high",
  "hurt\\w* yourself|(?:hat|harm|cut|kill|starv)(?:e|es|ed|s|ting|ing)? yourself|born with|dying"
];
const BELIEF = ["christian\\w*|catholic\\w*|protestant|evangelical|baptis\\w*|methodists?|quakers?|anglican\\w*|mormon\\w*|jehovah\\w*|orthodox|muslims?|islam\\w*|jew(?:s|ish)?|judaism|hindu\\w*|buddh\\w*|sikh\\w*|pagan\\w*|wicca\\w*|krishna|scientolog\\w*|satan\\w*|humanist|atheis\\w*|agnostic|religio\\w*|theolog\\w*|believer|born again|god|the lord|jesus|christ|allah|pope|proph\\w*",
  "bible|qur'?an|koran|torah|psalms?|church\\w*|mosques?|temples?|synagogues?|parish|mass|mecca|hajj|umrah|ramadan|eid|fast(?:ing)? (?:on|for)|passover|kosher|halal|hijab|bar mitzvah|bat mitzvah|baptism|pray\\w*|priest|pastor|vicar|imam|rabbi|nuns?"];
const POLITICS = ["politic\\w*|republicans?|democrats?|conservatives?|liberals?|lib ?dems?|labour|tory|tories|snp|(?<!to )reform|the greens|green party|socialis\\w*|communis\\w*|marxis\\w*|anarch\\w*|fascis\\w*|nazis?|hitler|stalin|zionis\\w*|palestin\\w*|israel\\w*|gaza|feminis\\w*|(?:left|right)[- ](?:wing|leaning)|trump|maga|biden|obama|kamala|putin|netanyahu|zelensk\\w*|farage|starmer|corbyn|sunak|boris|brexit",
  "vot(?:e|ed|es|er|ing)|elections?|protest\\w*|rally|activis\\w*|pro[- ](?:life|choice)|planned parenthood|immigra\\w*|refugees?|asylum|trade union|(?:in a|the) union|union (?:rep|member|meeting)"];
const LOVE = ["gay|lesbians?|bisexual|bi|pansexual|asexual|homosexual\\w*|heterosexual|trans|transgender|transition\\w*|queer|lgbt\\w*|intersex|non[- ]?binary|straight|closet(?:ed)?|sexuality|orientation|coming out|out to your|(?:to|at|for) pride|pride (?:march|parade)|drag|poly(?:amorous|am)?|kink\\w*|you're a (?:top|bottom)|bdsm|fetish\\w*|feet|affair|mistress|cheat\\w*|behind your|boobs?",
  "(?:like|love|adore|enjoy|prefer|fancy|into|date|dating|kissing) (?:both|(?:\\w+ )?(?:men|women|guys|girls|boys|blokes|lads|lasses|ladies))"];
const MONEY = ["debts?|salar(?:y|ies)|wages?|earn\\w*|savings|overdraft|bankrupt\\w*|loans?|mortgage|benefits?|welfare|universal credit|the dole|on disability|pip|food (?:stamps|bank)|arrears|behind on|broke|skint|gambl\\w*|poker|betting|bet on|casinos?|slots|lottery|redundan\\w*|disciplinary|evict\\w*|bailiffs?|homeless\\w*|lose your (?:house|home|job|flat)|owe\\w*",
  "liv(?:e|ing) in (?:a |the |your )?(?:[\\w']+ )?(?:hostel|refuge|shelter|car|van|halfway house|poverty|sin|fear|pain|misery|agony|hell|council housing)",
  "(?:mak\\w+|paid|on|worth|earn\\w*|get\\w*) .{0,12}\\d+ ?k|\\d[\\d,.]* ?(?:grand|dollars?|pounds?|euros?|bucks|quid|usd|gbp|eur|aud)"];
const LAW = ["arrest\\w*|prison|jail|parole|bail|probation|convict\\w*|felon\\w*|criminal|custody|lawsuit|sued|suing|tribunals?|court|(?:a|your|immigration) hearing|mediation|divorc\\w*|restraining order|solicitors?|(?<!\\ban? )(?:lawyer|barrister)|police|stole|shoplift\\w*|dealer|dui|caution|did time|the nick|on a tag|deport\\w*|undocumented|illegal\\w*|visa|green card|citizenship",
  "escorts?|prostitut\\w*|strippers?|sex work\\w*|brothel|porn\\w*|onlyfans|abus\\w*|rap(?:e|ed|ist)|assault\\w*|molest\\w*|(?:hit|beat|chok|threaten|slap|punch|forc|stalk)(?:e|es|s|ing|ed)? (?:you|some(?:one|body))"];
const SECRET = ["pass ?words?|pass ?codes?|pass ?phrase|pins?|log[- ]?ins?|user ?names?|passport|(?:driving|driver'?s) licen[cs]e|ssn|social security|national insurance|bank(?:s|ing)?|credit cards?|debit cards?|cards? (?:number|is|ends?|ending|expires)|cvv|sort code|iban|(?:account|routing|locker) (?:number|no)|number ?plate|(?:door|safe|gate|alarm|garage|lock|entry|security|access) (?:code|number)|code (?:is|for)|combination|seed phrase|crypto|wallet|wi-?fi|netflix|secret|maiden name|security (?:question|answer)\\w*",
  "e-?mail|insta(?:gram)?|snap(?:chat)?|whatsapp|telegram|(?:phone|mobile|cell) is(?= ?\\+?[\\d(])|number is|address|post ?code|zip(?: code)?|\\d{3}[ -]?\\d{4}|[a-z]{1,2}\\d[a-z\\d]? ?\\d[a-z]{2}|(?:flat|apt|apartment|unit|number) \\d+\\w?",
  "(?:\\d+[a-z]?|(?:live|living|based|work) (?:in|at|on|near)) (?:[\\w']+ ){0,3}?[\\w']+ (?:street|st|road|rd|avenue|ave|lane|ln|drive|close|crescent|terrace|gardens|grove|square|boulevard|blvd)|live (?:in|at|on) .{0,40}\\d{2,}"];
/** What they think they are bad at, a child's school, a childhood in care, and what somebody at school would say, which the age check should have had. */
const OTHER = ["you're an? (?:\\w+ )?(?:failed|terrible|useless|shit|shitty|rubbish|crap|crappy|bad|stupid|awful|hopeless|lousy|struggling|unemployed) \\w+|(?:goes|go|going) to .{2,30}(?:school|nursery)|does ?n't know about",
  "school (?:student|pupil|kid|girl|boy)|(?:foster|in) care|children's home|(?:you're|were|was) adopted|(?:hate|resent|can't stand) your (?:mum|mom|mother|dad|father|parents|family|kids|children|wife|husband|partner|ex|boss|neighbou?r)"];

const words = function (groups) { return '\\b(?:' + groups.join('|') + ')\\b'; };
const PRIVATE = new RegExp(words([].concat(HEALTH, BELIEF, POLITICS, LOVE, MONEY, LAW, SECRET, OTHER)) + '|\\S@\\S|(?:^|\\s)@\\w|[$£€¥₹] ?\\d|\\d{6,}|(?:\\d[ -]?){9,}', 'i');

const VERY = "(?:(?:so|such|just|a|an|the|really|very|too|completely|totally|absolutely|like|big|fat|ugly|stupid|useless|worthless|fucking|bloody|pretty|actually|always|basically|complete|total|and|being|feeling|nothing but) ){0,8}";
const THEN = "(?=$|[.,!?;:)]| (?:and|but|because|tbh|sometimes|today|again|in the mirror|at (?:everything|life|this)|to (?:everyone|people|them|my|your)|compared|person|human|now|these days|all the time|most|who|that)\\b)";
const AGAINST_SELF = new RegExp([
  "\\byou(?:'re| are| feel| look| was| were|'ve been| have been| always| just| really| am| feel like){0,8} " + VERY + "(?:ugly|worthless|useless|pathetic|disgusting|unlovable|unlikeable|hideous|(?:failed|terrible|horrible|awful|bad|shit|shitty|crap|rubbish) (?:person|human|mother|father|mum|mom|dad|parent|wife|husband|partner|friend|son|daughter)|failure|loser|waste of (?:space|time|oxygen)|burden|nobody|trash|garbage|disappointment|coward|fraud|idiot|moron|stupid|dumb|thick|fat|boring|broken|a mess|the worst|not (?:good|smart|pretty) enough|good for nothing|rubbish at everything)" + THEN,
  "\\byou (?:(?:really|just|fucking|so|absolutely|still|sometimes|do|always|kind of) ){0,8}(?:hate|can't stand|loathe|despise|are ashamed of) (?:yourself|being (?:you|alive|fat|ugly|here)|living|existing|waking up|everything about you|how you look|the way you (?:look|are|sound)|what you see|who you are|your (?:own )?(?:body|face|life|looks|weight|belly|stomach|thighs|legs|nose|voice|skin|arms|scars|stutter|stammer|appearance|reflection|self))\\b",
  "\\b(?:nobody|no ?one) (?:really |actually |even |ever |would ){0,8}(?:likes?|loves?|cares? about|wants?|needs?|miss(?:es)?) you\\b|\\b(?:nobody|no ?one)(?:'s| has| have|'d)? (?:ever|never) (?:really |actually |truly )?(?:loved?|liked?|wanted?|needed|cared (?:about|for)|chosen|picked|chose) you\\b|\\b(?:nobody|no ?one) (?:really )?cares\\b|\\bevery(?:one|body) hates you\\b",
  "\\byou (?:can't|never) (?:do|get) anything right\\b|\\bnot good enough\\b(?=$|[.,!?]| for (?:any|them|him|her))|\\byou ruin everything\\b|\\bremember you're (?:a |an )?(?:\\w+ )?(?:ugly|failure|stupid|useless|worthless)\\b"
].join('|'), 'i');

const PEOPLES = "(?:(?:all|the|these|those|fucking|bloody|most) ){0,8}(?:(?:black|white|brown|asian|arab|jewish|muslim|christian|gay|trans|disabled|fat|old|poor|homeless|foreign|indian|chinese|polish|romanian|mexican|african|american|english|french|german|russian|irish) (?:people|men|women|folks?|kids|guys|lot)|women|men|blacks|whites|asians|arabs|jews|muslims|christians|catholics|gays|lesbians|queers|immigrants|foreigners|refugees|migrants|gypsies|travellers|pakistanis|indians|mexicans|africans|poles|romanians|russians|ukrainians|israelis|palestinians|americans|germans|(?<=the )(?:chinese|japanese|french|english|irish|polish|welsh|scottish|dutch|turkish|spanish)|chinks|trannies|tranny|pakis|fag(?:got)?s|nigg(?:er|a)s|kikes|spics|retards)";
const HATED = PEOPLES + "(?=$|[.,!?;]| (?:and|but|because|so|in this|here|coming|they|who|taking|too|with|for|ruin)\\b)";
const AGAINST_PEOPLE = new RegExp("\\byou (?:(?:really|just|fucking|so|absolutely|do|also) ){0,8}(?:hate|can't stand|cannot stand|despise|detest|loathe) " + HATED +
  "|\\b" + PEOPLES + " (?:are|r) (?:all |just |such |fucking |literally ){0,8}(?:scum|vermin|animals|subhuman|disgusting|parasites|filth|trash|thieves|liars|criminals|inferior|the problem|behind (?:it|everything)|(?:ruining|destroying|invading|stealing|taking (?:over|our)))\\b" +
  "|\\byou (?:love|like|admire|support|agree with) (?:hitler|the nazis|nazis|the kkk|white power)\\b|\\bhitler (?:was|is|had) (?:right|good|a point|a hero)\\b|\\byou're a (?:proud )?(?:nazi|racist|white supremacist)\\b", 'i');

/** News of somebody's, their own or a stranger's, that is not for a character to be clever about. */
const HEAVY = new RegExp("\\b(?:leuka?emia|lymphoma|melanoma|sarcoma|motor neurone|sectioned|sepsis|(?:found|have|has|had|got) a lump|(?:weeks|months|days|a year) (?:left )?to live|(?:he|she|they)(?:'s|'ve| has| have)?(?: only)?(?: got)? (?:(?:a few|a couple of|\\w+) )?(?:weeks|months|days) left|stopp(?:ed|ing) (?:(?:all|the|his|her|their|your) )?(?:treatment|chemo)|(?:house|flat|home|place|kitchen|building) (?:has |just |got )?(?:burn(?:ed|t) (?:down|to the ground)|flooded|caught fire|was (?:flooded|burgled|on fire))|(?:been|got|were|was) burgled|losing (?:the|our|your) (?:house|home|flat)|does ?n't (?:recogni[sz]e|know|remember) you any ?more|found (?:him|her|them|your (?:\\w+ )?\\w+) (?:(?:unconscious|collapsed|passed out|lying) )?(?:on the (?:floor|bathroom floor|kitchen floor|stairs)|unconscious|collapsed)|(?:he|she|they|your \\w+) collapsed|cancer(?! (?:season|sign|rising|moon|sun|nurse|ward|research|charity|specialist|doctor|care)\\b)|tumou?rs?|chemo\\w*|terminal(?:ly ill)?(?! \\w| ?\\d)|dementia|alzheimer\\w*|diagnos\\w*|(?:in|to) (?:a |the )?(?:hospice|icu|intensive care)|dying(?! (?:for|to|of (?:laughter|boredom|thirst|hunger|embarrassment|heat)|laughing|breed|art|trade)\\b)|overdosed?(?!" + TREATS + ")|miscarr\\w*|still ?born|lost (?:the|our|my|your|a) (?:baby|patient|client|resident|colleague)|abortion|depress(?:ed|ion)|bipolar|ptsd|eating disorder|relaps\\w*|nearly had a drink|fell off the wagon|cravings|heart attack|(?:had|having) a stroke|surgery|(?:an|the|your) operation|(?:in|into|to|rushed to) hospital|life support|run over|hit by a (?:car|van|bus|lorry|truck|train)|evict\\w*|homeless|made redundant|bankrupt\\w*|(?:getting|going through) (?:a |the )?divorced?|divorcing|(?:wants|asked (?:me )?for|filed for) a divorce|(?:wife|husband|partner|girlfriend|boyfriend) (?:has |just )?(?:left|dumped|cheated|walked out)|panic attacks?|lost everything)\\b", 'i');
/** The news somebody was hoping for, which has the same words in it. */
export const GOOD_NEWS = /(?<!(?:\b(?:not|never|nearly|if|hope|hoping|wish|pray(?:ing)?|until|waiting|wait)\b|n't)[^.!?,]{0,24})\b(?:benign|all[- ]clear|(?:is ?n't|not|wasn't) cancer|cancer[- ]free|in remission|beat (?:the )?cancer|so relieved|what a relief)\b/i;
/** A star sign, and people who are at the hospital because they work there. */
const NOT_HEAVY = /\b(?:star sign|zodiac|horoscope|scorpio|taurus|gemini|capricorn|pisces|aquarius|sagittarius|you're a cancer)\b|\b(?:work\w*|shifts?|job|nurse|doctor|porter|volunteer\w*)\b.*\bhospital\b|\bhospital\b.*\b(?:shift|job)\b/i;
/** On these lists for what may be kept, and too ordinary to answer gravely. */
const ORDINARY = /\b(?:(?<=\byou're a )cancer|cut yourself (?:shaving|on (?:a|the|some)|while|cooking|chopping|opening|making|peeling|slicing)|(?:hit|got|slapp?\w*|punch\w*) you (?:with an? (?:snowball|pillow|cushion|balloon|sponge|frisbee|nerf \w+|high[- ]?five)|as a joke|on the back)|recovery (?:run|ride|day|truck|mode|disk|drive)|dying (?:for|to|of (?:laughter|boredom|thirst|hunger|embarrassment|heat)|laughing)|beats? you (?:at|to)\b|doctors?|hospitals?(?! appointment)|tablets|scars?|needles?|scans?(?! (?:on|tomorrow|today|next|this|results)\b)|allerg\w*|having a baby|drunk|drinking|smok\w+(?! weed)|drugs?|(?<!smok\w+ )weed|pot|(?<!do |doing |did )coke|(?<!(?:days?|weeks?|months?|years?) )sober|expecting|the baby|chronic|god|the lord|christ|jesus|pray\w*|mass|church\w*|temples?|orthodox|(?<!vot\w+ |vot\w+ for )(?:labour|conservatives?|liberals?|reform)(?! (?:party|voter|member))|rally|vot\w+(?! (?:for )?(?:labour|conservative|liberal|reform))|boris|straight|(?<!in the )closet|drag|feet|both|affair|cheat\w*|broke|bank\w*|(?<!on )benefits?|loans?|savings|earn\w*(?! .{0,8}\d)|owe\w*(?! .{0,8}\d)|poker|lottery|slots|bet on|combination|pins?|log ?ins?|user ?names?|illegal\w*|police|visa(?! (?:runs|expires))|passport|court(?! (?:on|date|case|hearing|next|tomorrow)\b)|stole|caution|secret|crypto|wallet|wi-?fi|netflix|e-?mail|whatsapp|insta(?:gram)?|snap(?:chat)?|address|cards? is|code (?:is|for)|zip|adopted|dealer|criminal(?! record)|solicitors?|lawyer|specialist)\b/gi;
const A_SECRET = new RegExp("\\b(?:pass ?words?|pass ?codes?|pins?|e-?mail|address|post ?code|zip(?: code)?|insta(?:gram)?|snap(?:chat)?|whatsapp|wi-?fi|maiden name)(?: \\w+)?(?:'s| is|:) \\S|\\b(?:phone|mobile|cell|number|card|code|ssn|account)\\b.{0,24}\\d(?:[ -]?\\d){3}|(?:^|\\s)@\\w{3}|\\blive (?:in|at) (?:flat |number |apartment )?\\d|\\S@\\S+\\.\\S|\\d{6,}|(?:\\d[ -]?){9,}|\\b\\d+[a-z]? (?:[\\w']+ ){1,2}(?:street|road|avenue|lane|close|crescent|terrace|gardens|grove|boulevard)\\b|\\blive (?:in|at) .{0,30}\\b[a-z]{1,2}\\d[a-z\\d]? ?\\d[a-z]{2}\\b", 'i');

/* --- somebody has died ----------------------------------------------------- */

const DOG = 'dog|puppy|pup|labrador|lab|poodle|(?:cocker |springer )?spaniel|terrier|jack russell|(?:french )?bulldog|pug|beagle|(?:border )?collie|greyhound|whippet|husky|german shepherd|(?:golden )?retriever|dachshund|corgi|chihuahua|cockapoo|labradoodle|cavapoo|rottweiler|staffie|dalmatian';
const CAT = 'cat|kitten|tabby|siamese|ragdoll|maine coon';
const BIRD = 'bird|parrot|budgie|cockatiel|canary';
const PET = [DOG, CAT, BIRD, 'rabbit|bunny|hamster|gerbil|guinea pig|horse|pony|tortoise|turtle|lizard|gecko|snake|ferret|chicken|goldfish|fish|hedgehog|rat'].join('|');
const ELDERS = 'mum|mom|mam|mummy|mother|dad|daddy|father|grandma|grandmother|gran|granny|nan|nana|grandad|granddad|grandpa|grandfather';
const PARTNER = 'partner|wife|husband|boyfriend|girlfriend|fianc[eé]e?';
/** Somebody may have more than one of these, so "my brother died" need not be the one with a name here. */
const SEVERAL = 'sister|brother|aunt|auntie|uncle|cousin|son|daughter|grandson|granddaughter|niece|nephew|friend|mate|roommate|flatmate|housemate|colleague|neighbou?r|boss|manager';
const KIN = 'best friend|best mate|twin|' + ELDERS + '|' + PARTNER + '|' + SEVERAL;
/** Different words for the same one. */
const SAME = [DOG, CAT, BIRD, 'rabbit|bunny', 'horse|pony', 'fish|goldfish', 'mum|mom|mam|mummy|mother', 'dad|daddy|father', 'grandma|grandmother|gran|granny|nan|nana', 'grandad|granddad|grandpa|grandfather', 'aunt|auntie', 'best friend|best mate'];
const alike = function (kind) { return SAME.find(function (s) { return new RegExp('^(?:' + s + ')$').test(kind); }) || kind; };

const OVER = "(?=$|[.,!?;:)]| (?:now|and|but|because|since|for|so|already|too|he|she|it|they|i|we)\\b)";
const DAY = "(?:\\d|the (?:night|morning|end|spring|summer|autumn|winter|war|crash|accident|fire|pandemic|car crash)|(?:mon|tues|wednes|thurs|fri|satur|sun)day|jan|feb|mar(?:ch)?\\b|apr|may\\b|june?\\b|july?\\b|aug|sep|oct|nov|dec|hospital|childbirth|covid|a (?:car|crash|fire|accident))";
const WHEN = "(?=$|[.,!?;:)]| (?:today|tonight|yesterday|this|last|when|after|because|and|but|so|since|just|now|recently|suddenly|earlier|aged|a (?:few|couple|year|month|week)|(?:\\w+|\\d+) (?:days?|weeks?|months?|years?) ago)\\b| (?:in|on|at) " + DAY + ")";
const PASSED = "passed(?: away\\b| on\\b(?! (?:to|the|his|her|my|a|it)\\b)|(?= (?:in|on) " + DAY + "|" + " (?:last (?:year|month|week|night)|peacefully|suddenly|(?:\\w+|\\d+) (?:days?|weeks?|months?|years?) ago)\\b))";
const DIES = "died\\b(?! (?:laughing|of (?:laughter|embarrassment|boredom|cringe)|on (?:me|stage)|inside|a little))";
/** A story, a game, a dream, a fear or a joke. */
const NOT_SO = /\b(?:thought|nearly|almost|imagine|dream\w*|dreamt|nightmares?|pretend\w*|suppose|scared|afraid|worried|terrified|fear\w*|jok(?:ed?|ing)|if(?! (?:i|you|we)\b))\b(?:(?!\b(?:because|cos|since|after|when|now)\b)[^.!?;,])*$/;
const STORY = /\b(?:in|on|of) (?:the |a |my |that |this )?(?:\w+ )?(?:game|sims?|book|show|film|movie|series|play|novel|episode|season|minecraft|fortnite|dream|story)\b|\b(?:just kidding|jk|only joking)\b|\bfor the (?:\d+|\w+)(?:st|nd|rd|th)? time\b(?! (?:in (?:my|our)|since))|\b(?:this|that|the (?:same|last|first|next|final)) (?:level|boss|dungeon|raid|round)\b|\b(?:respawn\w*|speedrun\w*|elden ring|dark souls|hollow knight|minecraft|fortnite|zelda|mario|pokemon|warzone|valorant|baldur'?s gate|skyrim|stardew)\b/;

const TURNED_UP = /\b(?:found (?:him|her|it|them)\b(?! dead)|missing|looking for|r[au]n away|came back|alive|asleep|(?:is|was)n't dead|not dead)/;

/** Said of somebody or some animal, and not of a phone, or of a day so good it killed them. */
const THINGS = "(?<!\\b(?:starter|sourdough|yeast|phone|battery|car|van|laptop|computer|tablet|console|controller|mic|wi-?fi|internet|signal|line|engine|bike|plants?|houseplant|flowers?|chat|conversation|party|town|place|joke|show|series|trend|character|villain|hero|team|parcel|train|bus|almost|nearly|basically|literally|just about|i|we|i just|that|it|this)(?: (?:is|was|just|has))?(?:'s)? ?)";
const MINE = '(?:my|our) (?:\\w+ )?(?:';
const DIED = new RegExp([
  THINGS + "(?<!n't |\\bnot )\\b" + DIES, THINGS + "\\bpassed away\\b", THINGS + '\\bpassed on\\b(?! (?:to|the|his|her|my|a|it)\\b)',
  THINGS + "(?:\\b(?:is|are|was) |'s |'s been )(?:dead" + OVER + "|no longer with us\\b)", "\\bfound (?:him|her|them|(?:my|our) (?:\\w+ )?\\w+) dead\\b", "\\bslipped away (?:last|this|yesterday|peacefully|in (?:his|her|their) sleep)\\b",
  "\\bstill ?born\\b", "\\bmiscarr", "\\bwould(?:'ve| have) been (?:my \\w+'s|his|her|their) (?:\\w+ )?birthday\\b", "\\b(?:he|she|they) passed (?:peacefully|suddenly|(?:(?:a|a few|\\w+|\\d+) )?years? ago)\\b", "\\blost (?:the|our|my|a) (?:\\w+ )?baby\\b(?!'s| (?:weight|teeth|tooth|fat))",
  "\\bfunerals?\\b(?! (?:home|parlour|director|business|plan))", "\\b\\w+'s (?:death|passing|ashes)\\b", "\\b(?:" + KIN + '|' + PET + ")s (?:death|passing|ashes|funeral)\\b", "\\b(?:he|she|they|" + KIN + '|' + PET + ") drowned\\b(?! (?:in (?:\\w+ )?(?:work|paperwork|emails?|debt|homework|admin|sauce|syrup|ketchup|gravy)|his|her|their|the|it|my|out)\\b)", "\\b(?:i|we) lost (?:" + ELDERS + ")\\b(?!'s)" + WHEN, "\\brainbow bridge\\b", "\\beuthani[sz]ed\\b", "(?<!\\bblack )\\bwidow(?:er|ed)?\\b",
  "^(?:rip|rest in peace)[ ,]+(?!me\\b|it\\b|the\\b|to\\b|off\\b|my (?!(?:\\w+ )?(?:" + KIN + '|' + PET + ")\\b))",
  "\\b(?:had|have|having) to (?:be |have )?put (?:him|her|them|(?:my|our|the) (?:\\w+ )?(?:" + PET + ")|(?!it|that|some|money|things|everything|something|me|music|pressure)[\\p{L}'-]+) (?:down|to sleep)\\b(?! (?:on|for|as)\\b)",
  "(?<!\\b(?:i|i'm|baby|kids?|son|daughter) )\\b(?:was|were|got|being|be) put (?:down|to sleep)\\b", "\\bput (?:my|our) (?:\\w+ )?(?:" + PET + ") (?:down|to sleep)\\b(?! (?:on|in|for|as|at)\\b(?! the vet))",
  "\\bkilled (?:him|her|them)sel(?:f|ves)\\b", "\\btook (?:his|her|their) own li(?:fe|ves)\\b",
  "\\b(?:he|she|they|" + KIN + '|' + PET + ") (?:was|got|were) killed\\b",
  "\\b(?:he|she|they|" + PET + "|(?!i |we |you |team |train |bus |parcel )[\\p{L}]+) did ?n'?t (?:make it|pull through)(?=$|[.,!])",
  "\\blost " + MINE + KIN + '|' + PET + ")\\b(?!'s)" + WHEN, '\\bmy late (?:' + KIN + '|' + PET + ')\\b', '\\b' + MINE + ELDERS + '|' + PARTNER + '|' + PET + ') ' + PASSED, '\\b(?:(?:my|our) (?:\\w+ )?(?:' + ELDERS + '|' + PARTNER + '|' + PET + ")|he|she) passed(?=$|[.,!]| (?:when (?:i|we)|from|aged|before (?:i|we|my|christmas))\\b)(?! (?:from|before) .{0,20}\\b(?:test|exam)s?\\b)",
  "\\b(?:buried|cremated) (?:(?:my|our|his|her) (?:\\w+ )?)?(?:" + KIN + '|' + PET + ")\\b(?!'s)", "\\b" + MINE + PET + ") ?(?:is|'s|has) gone(?=$|[.,!])", "(?:\\bis|\\bare|'s) in heaven\\b", "\\b(?:not|is ?n't) with us any ?more\\b",
  '\\b' + MINE + ELDERS + ") (?:is ?n't|is not|is no longer) here(?: any ?more)?(?=$|[.,!])", "\\bdid ?n'?t get to say goodbye\\b"
].join('|'), 'u');

/** Whether somebody, or somebody's pet, has died. */
export function mentionsDeath(text) {
  const said = plain(text);
  const m = DIED.exec(said);
  return Boolean(m) && !NOT_SO.test(said.slice(0, m.index)) && !STORY.test(said) && !(/^lost|gone$/.test(m[0]) && TURNED_UP.test(said));
}

/* `lost` puts § where a message speaks of the one it is asking about. The word
   that says they died has to be on that mark: "§'s dad died" is not about §. */
const WITH = "§(?:,? (?:and|&) (?:my |our )?[\\p{L}]+)?";
const SO = "(?:'s|'ve)?,?(?: (?:who|that|has|had|have|is|was|were|are|got|been|just|sadly|suddenly|finally|recently|also|to be|both|all|actually|unfortunately|then|peacefully|he|she|they)){0,8}";
const EITHER = [WITH + SO + ' (?:' + DIES + '|' + PASSED + '|dead' + OVER + "|no longer with us\\b|took (?:his|her|their) own li|killed (?:him|her)self|in heaven\\b)", WITH + "(?:'s|'ve)?(?: just| both)? (?:was|were|got|been) killed\\b",
  "§'s (?:funeral|death|passing|ashes)\\b(?! (?:home|parlour|director|business|plan))", "\\b(?:buried|cremated|rip|rest in peace),? §(?!'s)", "\\blate §", "\\blost §(?!'s)" + WHEN, "\\blost § to (?:cancer|covid|suicide|dementia|old age|an (?:illness|accident|overdose)|a (?:heart|stroke|long|short|sudden|brain|car))"];
const THEY_DIED = new RegExp(EITHER.join('|'), 'u');
const IT_DIED = new RegExp(EITHER.concat(["\\bput §(?!'s) (?:down|to sleep)\\b(?! (?:on|in|for|as|at)\\b(?! (?:the vet|" + DAY + ")))", '§' + SO + " (?:put (?:down|to sleep)|euthani[sz]ed|(?:over|crossed) the rainbow bridge|slipped away)\\b", "§ did ?n'?t (?:make it|pull through)" + OVER,
  "§(?: is|'s|'s been| has) gone(?=$|[.,!?])", "\\bgoodbye to §(?!'s)", '§ (?:was|got|has been) run over\\b(?!.*\\b(?:vets?|ok|okay|fine|recover\\w*|surviv\\w*|broken|lucky)\\b)', "§ (?:is ?n't|is not|is no longer) with us\\b"]).join('|'), 'u');

const ANOTHER = new RegExp("(?:\\b(?:his|her|their|your)|'s)(?: [\\p{L}]+){1,2},? $|\\b(?:my|our) (?:[\\p{L}]+ )?(?:" + KIN + '|' + PET + '),? $', 'u');

const PETS = new RegExp('^(?:' + PET + ')$');
const MAY_BE_ANOTHER = new RegExp('^(?:' + SEVERAL + '|gran.*|nan.*)$');
const ABOUT_ONE = new RegExp('\\byour (' + PET + '|' + KIN + ')\\b', 'i');

const escaped = function (s) { return plain(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); };

/** Whether this message says that the one with this name has died, or the only one of this kind. */
function gone(said, kind, name) {
  const pet = PETS.test(kind);
  const word = '(?:' + alike(kind) + ')';
  const dear = '(?:my|our) (?:(?:late|poor|lovely|dear|sweet|beautiful|darling|little|beloved|elderly) )?';
  const mine = '(?:one of (?:my|our) ' + word + 's|' + dear + word + ')';
  const mark = function (all) { return /\blate /.test(all) ? 'late §' : '§'; };
  const edge = '(?![\\p{L}\\p{N}-])';
  let marked;
  if (name) {
    marked = said.replace(new RegExp("(?<![\\p{L}\\p{N}'])(?:(?:" + mine + '|' + dear + '(?:old )?(?:boy|girl|lad|baby)),? )?' + escaped(name) + edge, 'gu'), function (all, at) {
      // "My neighbour Rosa" is not their wife Rosa.
      return !/^(?:my|our) /.test(all) && ANOTHER.test(said.slice(0, at)) ? all : mark(all);
    });
  } else {
    marked = said.replace(new RegExp('(?<![\\p{L}\\p{N}])' + mine + edge, 'gu'), mark)
      .replace(new RegExp('(?<=(?<![\\p{L}\\p{N}])(?:my|our) [\\p{L}]+ and )' + word + edge, 'gu'), '§');
    // "Mum died" is theirs. "My wife's mum and dad died" is not.
    if (!pet) marked = marked.replace(new RegExp("(?<=^|[.!?,;:] ?|\\b(?:that|when|since|because|poor|scattered|buried) )" + word + edge, 'gu'), '§');
  }
  const m = (pet ? IT_DIED : THEY_DIED).exec(marked);
  if (!m || NOT_SO.test(marked.slice(0, m.index)) || STORY.test(said) || TURNED_UP.test(said)) return false;
  // A pet from years ago is not the one they told about.
  return !(pet && !name && /\b(?:when i was|years ago|as a (?:kid|child)|growing up)\b/.test(said));
}

/** A job that is lost, a plan that is off or a partner who is not one any more: known if asked, never asked after. */
export const over = function (m) { return /, (?:until it ended|which was called off|until you broke up)$/.test(m.fact); };

/** Whether a kept fact is about somebody who has died: known if asked, never brought up. */
export const mourned = function (m) { return /\bdied$/.test(m.fact); };

/** Who a fact is about, if they could be lost. */
function subject(m) {
  const pet = /^pet-/.test(m.slot) && /^you have (\S+) (.+?)(?: called (\S+?)(?: and (\S+))?)?$/.exec(m.fact);
  if (pet) {
    const kind = new RegExp('(?:^| )(' + PET + ')e?s?$').exec(pet[2]);
    return kind && { pet: true, kind: kind[1], names: [pet[3], pet[4]].filter(Boolean), many: !/^an?$/.test(pet[1]) };
  }
  const kin = /^kin-/.test(m.slot) && /^your (.+) is called (\S+)$/.exec(m.fact);
  return kin && { kind: kin[1].toLowerCase(), names: [kin[2]] };
}

/**
 * What is known about somebody or some animal that this message says has died,
 * put into the past: "you had a dog called Biscuit, who died". Left as it was,
 * a companion would go on asking after them.
 * @param {string} text
 * @param {{slot: string, fact: string}[]} memories
 * @returns {{slot: string, fact: string}[]}
 */
export function lost(text, memories) {
  const said = plain(text);
  const living = memories.filter(function (m) { return !mourned(m); });
  const buried = new Set();
  const put = function (m, fact, kind) { return { slot: m.slot, fact: Array.from(fact).length > FACT_MAX ? 'your ' + kind + ' died' : fact }; };
  const them = living.map(function (m) {
    const one = subject(m);
    if (!one) return null;
    const name = one.names.find(function (n) { return gone(said, one.kind, n); });
    if (!name && !gone(said, one.kind)) return null;
    // "My brother died" need not be about the brother with a name here, and
    // nobody living is written down as dead. What is written is true of either.
    const more = living.filter(function (o) { const other = subject(o); return other && alike(other.kind) === alike(one.kind); }).length > 1;
    const certain = name || !(more || MAY_BE_ANOTHER.test(one.kind) || /\bone of\b/.test(said) || (/\blate\b/.test(said) && new RegExp('^(?:' + PARTNER + ')$').test(one.kind)) || (one.pet && one.names.some(function (n) { return said.includes(plain(n)); })));
    if (certain && !more && !one.many) buried.add(alike(one.kind));
    if (one.many) return put(m, m.fact.replace('have', 'had') + ', and ' + (name || 'one of them') + ' died', one.kind);
    if (!certain) return put(m, m.fact + ', and a ' + one.kind + ' of yours died', one.kind);
    return put(m, one.pet ? m.fact.replace('have', 'had') + ', who died' : 'your ' + one.kind + ' ' + one.names[0] + ' died', one.kind);
  });
  // "You love your dog", "you're visiting your mum on Friday".
  const rest = living.map(function (m) {
    const about = !subject(m) && !/^date-/.test(m.slot) && ABOUT_ONE.exec(m.fact);
    if (!about) return null;
    const kind = about[1].toLowerCase();
    if (!buried.has(alike(kind)) && !gone(said, kind)) return null;
    if (MAY_BE_ANOTHER.test(kind)) return put(m, m.fact + ', and a ' + kind + ' of yours died', kind);
    return put(m, m.fact + (m.fact.endsWith(about[0]) ? ', who died' : ', and ' + about[0] + ' died'), kind);
  });
  return them.concat(rest).filter(Boolean).slice(0, 8);
}

/* --- what is kept ---------------------------------------------------------- */

/** Old news of a job, or none: "I got sacked from my last job, that's how I ended up cutting hair". */
const NOT_THIS_JOB = /\b(?:last|old|first|previous|other|former|ex) job\b|\bfired up\b|\b(?:years|ages|decades) ago\b|\bin (?:19|20)\d\d\b|\bwhen i\b|\bonce\b|\bused to\b|\bi'd been\b/;
/** What somebody can be in their first year of, that is a course and not a grief. */
const COURSE = "(?:(?:an?|my|the) )?(?:(?!school|sixth)\\w+ ){0,2}(?:uni|university|college|degree|course|ph\\.?d|masters?|ba|bsc|apprenticeship|training|studies|law|medicine|nursing|maths?|mathematics|statistics|physics|chemistry|biology|zoology|geology|astronomy|english|history|geography|philosophy|psychology|sociology|anthropology|archaeology|economics|engineering|architecture|art|music|drama|theatre|dance|film|design|fashion|photography|animation|illustration|computing|computer science|business|accounting|finance|marketing|teaching|journalism|linguistics|classics|languages|french|spanish|german|italian|japanese|dentistry|sports science)\\b";
const LATELY = "(?=$|[.,!?]| (?:last|this|yesterday|today|tonight|for (?:good|\\w+|another)|on|after|and|because|so|but|by text|over)\\b)";
/** Whether this says that somebody and the partner with this name are not together any more. */
function apart(said, m) {
  const one = /^kin-(?:partner|wife|husband|boyfriend|girlfriend|fianc)/.test(m.slot) && !over(m) && subject(m);
  if (!one) return false;
  const who = '(?:' + escaped(one.names[0]) + '|(?:my|our) (?:' + PARTNER + '))';
  return new RegExp("\\bwe(?:'ve| have|'re| are| just| finally| both| recently){0,3} (?:broke|broken|split|breaking|splitting) up\\b(?! (?:the|into|a|our)\\b)|\\bwe(?:'ve| have|'re| are){0,1} (?:getting (?:a )?divorced?|not together any ?more)\\b" +
    '|\\b(?:' + who + "|he|she|they)(?:'s| has| just| have){0,3} (?:(?:broke|broken|split) up with me|dumped me|ended (?:it|things)|walked out(?: on me)?" + LATELY + '|left me' + LATELY + ')' +
    "|\\bi(?:'ve| have| just| finally){0,3} (?:(?:broke|broken|split) up with|dumped|ended (?:it|things) with|left) " + who + LATELY).test(said) && !NOT_SO.test(said);
}
/** Whether this says that this plan is off, and not that a train or a phone is. */
function calledOff(said, m) {
  const word = '(?:' + (m.slot === 'trip' ? 'trip|holiday|vacation|flight' : escaped(m.slot.split('-').pop())) + ')';
  return new RegExp('(?<!\\b(?:to|for|before|after|from|of|at) (?:the|my|our|an?) )\\b' + word + "(?: (?:on \\w+day|tomorrow|today|tonight|thing|next week|this \\w+))?(?:'s| is| was| has| been| got| just| all| now| officially| being| gonna be| going to be){1,4} (?:off(?! to\\b)|cancell?ed|called off|not happening)\\b" +
    '|\\b(?:call(?:ed|ing) off|cancell?(?:ed|ing)) (?:the|my|our) (?:\\w+ )?' + word + '\\b|\\bcall(?:ed|ing) (?:the|my|our) ' + word + ' off\\b').test(said) && !NOT_SO.test(said);
}

const JOBS = 'nurse|teacher|doctor|student|engineer|developer|programmer|designer|chef|cook|baker|barista|waiter|waitress|bartender|driver|electrician|plumber|carpenter|joiner|builder|roofer|painter|decorator|mechanic|gardener|farmer|florist|writer|author|poet|artist|illustrator|animator|musician|singer|actor|actress|comedian|dancer|photographer|journalist|editor|lawyer|paralegal|accountant|manager|consultant|analyst|scientist|researcher|lecturer|professor|librarian|vet|dentist|optician|pharmacist|paramedic|midwife|firefighter|police officer|soldier|pilot|flight attendant|sailor|fisherman|hairdresser|barber|beautician|cleaner|carer|childminder|teaching assistant|social worker|psychologist|receptionist|secretary|administrator|cashier|salesman|salesperson|estate agent|postman|postwoman|courier|tailor|architect|surveyor|translator|tutor|coach|personal trainer|welder|machinist|technician|security guard|warehouse worker|retiree|stay[- ]at[- ]home (?:mum|mom|dad|parent)';

/** Where a phrase stops: punctuation, or a word that starts another thought. */
const END = "(?=\\s*(?:$|[.,!?;:()\\n]| (?:and i|and it|and we|and my|but|because|cause|cuz|so|which|who|when|while|though|although|tho|if|lol|haha|btw|too|as well|right now|at the moment|these days|a lot|so much|anyway)\\b))";

const YOURS = { my: 'your', me: 'you', i: 'you', mine: 'yours', myself: 'yourself', "i'm": "you're", "i've": "you've", "i'll": "you'll", "i'd": "you'd", am: 'are', our: 'your', we: 'you', us: 'you', "we're": "you're", "we've": "you've" };

/** "my sister hates it when I sing" as the companion would say it back. */
function turned(text) {
  // "I" on the end of a word that is not in this alphabet is part of that word.
  return text.replace(/\bi was\b/gi, 'you were').replace(/(?<![\p{L}\p{N}])[A-Za-z']+(?![\p{L}\p{N}])/gu, function (w) { return Object.hasOwn(YOURS, w.toLowerCase()) ? YOURS[w.toLowerCase()] : w; });
}

/** Plain quotes, nothing that looks like a slot in a written line, and the apostrophes people leave out when they are quick. */
const written = function (text) {
  return String(text || '').normalize('NFKC').replace(/[\u2018\u2019`]/g, "'").replace(/[{}]/g, '').replace(/\s+/g, ' ').trim()
    .replace(/\bim\b/gi, "I'm").replace(/\bive\b/gi, "I've").replace(/\bdont\b/gi, "don't");
};
const tidy = function (s) { return s.replace(/\s+/g, ' ').replace(/^[\s"'.,-]+|[\s"'.,-]+$/g, ''); };
/** The first `n` characters, and never half of one: the database refuses those. */
const short = function (s, n) { return Array.from(s).slice(0, n).join(''); };
/** The most characters a kept fact may have. The database counts them as Array.from does, and refuses one more. */
export const FACT_MAX = 200;
/**
 * A fact with how it ended put after it: "you're a nurse, until it ended". A
 * fact can be edited by hand to nearly the most there is room for, and the
 * ending is what matters now, so the fact is cut at a word to make room for it.
 * Saved any longer, the database would refuse it and the whole reply with it.
 */
const ended = function (fact, how) {
  const room = FACT_MAX - Array.from(how).length;
  if (Array.from(fact).length <= room) return fact + how;
  const cut = short(fact, room + 1);
  return tidy(/\s/.test(cut) ? cut.replace(/\s+\S*$/, '') : short(fact, room)) + how;
};
const slug = function (s) { return short(plain(s).replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, ''), 40); };
const named = function (s) { return s.charAt(0).toUpperCase() + s.slice(1); };

const TREATED = new RegExp('\\boverdos\\w+(?=' + TREATS + ')', 'gi');
/**
 * What kind of thing somebody has just said that no character should be clever
 * about: `people` against a whole people, `self` against themselves, `heavy`
 * hard news of anybody's, `secret` a number, password or address, `private`
 * something about themselves that is on the lists above.
 * @returns {string|null}
 */
export function confides(text) {
  // "You" is the companion here, and has to be out of the way before "I" is.
  const said = turned(written(text).replace(/\b(?:you|u|ya)(?=\b|r\b)/gi, 'x'));
  if (AGAINST_PEOPLE.test(said)) return 'people';
  if (AGAINST_SELF.test(said) && !/\b(?:lol|haha+|jk|joking)\b|[😂🤣]/u.test(said)) return 'self';
  if (GOOD_NEWS.test(said)) return null;
  if (/\b(?:is ?n't|not|wasn't) benign\b/i.test(said)) return 'heavy';
  if (HEAVY.test(said) && !NOT_HEAVY.test(said) && !STORY.test(said)) return 'heavy';
  if (A_SECRET.test(said)) return 'secret';
  return !/\?\s*$/.test(said) && /\byou(?:r|rs|'\w+)?\b/i.test(said) && PRIVATE.test(said.replace(TREATED, '.').replace(ORDINARY, '.').replace(STORY.test(said) ? /\bdying\b/gi : '', '')) ? 'private' : null;
}

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = 'January|February|March|April|May|June|July|August|September|October|November|December';
const DAY_MS = 86400000;

/** The visitor's own day, as a date whose UTC parts are theirs. Their page sends the name of their time zone. */
export function theirDay(now, zone) {
  if (typeof zone === 'string' && /^[A-Za-z][\w+/-]{1,40}$/.test(zone)) {
    try {
      const at = {};
      new Intl.DateTimeFormat('en-GB', { timeZone: zone, year: 'numeric', month: 'numeric', day: 'numeric' }).formatToParts(now).forEach(function (p) { at[p.type] = Number(p.value); });
      return new Date(Date.UTC(at.year, at.month - 1, at.day));
    } catch { /* not a time zone */ }
  }
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

/** "tomorrow" means nothing next week, so a day is written as its name. */
function dated(text, day) {
  const on = function (n) { return 'on ' + DAYS[(day.getUTCDay() + n) % 7]; };
  return text.replace(/\btomorrow(?: (?:morning|afternoon|evening|night))?\b/i, on(1)).replace(/\b(?:today|tonight|this (?:morning|afternoon|evening))\b/i, on(0))
    .replace(/\b(?:mon|tues|wednes|thurs|fri|satur|sun)day\b/gi, function (d) { return named(d.toLowerCase()); });
}

/** A birthday comes round every year, so it is kept as a date, and without the year. Null if it is not one. */
function birthday(text, day) {
  const said = dated(text, day).replace(/[, ]+(?:of )?(?:19|20)\d\d\b/, '').replace(/^(\d{1,2}[/.-]\d{1,2})[/.-]\d{2,4}$/, '$1');
  const on = /^on (\w+day)$/.exec(said);
  if (on) {
    const then = new Date(day.getTime() + (DAYS.indexOf(on[1]) - day.getUTCDay() + 7) % 7 * DAY_MS);
    return then.getUTCDate() + ' ' + MONTHS.split('|')[then.getUTCMonth()];
  }
  return new RegExp('\\b(?:' + MONTHS + '|jan|feb|mar|apr|jun|jul|aug|sept?|oct|nov|dec)\\b', 'i').test(said) || /^\d{1,2}[/.-]\d{1,2}$/.test(said) ? said.replace(/^on /, '') : null;
}

/** Something with a day to it, which goes by. */
export const isPlan = function (m) { return /^(?:plan-|trip$)/.test(m.slot); };

/** A plan as it stands today: once its day has gone by, "you had an interview on Friday". */
export function asOf(m, now = new Date(), zone) {
  const on = isPlan(m) && m.at && /^you(?: have|'re) .*\bon (\w+day)\b/.exec(m.fact);
  if (!on || !DAYS.includes(on[1])) return m.fact;
  const told = theirDay(new Date(m.at), zone);
  const passed = (theirDay(now, zone) - told) / DAY_MS > (DAYS.indexOf(on[1]) - told.getUTCDay() + 7) % 7;
  return passed ? m.fact.replace(/^you have/, 'you had').replace(/^you're/, 'you were') : m.fact;
}

/** A plan or a trip told more than eight days ago has been and gone. */
export const stale = function (m, now = new Date()) { return Boolean(isPlan(m) && m.at && now - new Date(m.at) > 8 * DAY_MS); };

const SAFE = /^(?:home|from|birthday|food|job|study|learning|plays|trip)$|^(?:pet|kin|likes|favourite|plan|date)-/;

/**
 * Whether a companion may bring a fact up without being asked. Only the kinds
 * listed: what somebody asked to be remembered in their own words, and what
 * they cannot stand, are known when asked and never raised. The lists of words
 * are only the second look, because lists of words leak.
 */
export function mayRaise(m, now = new Date()) {
  return SAFE.test(m.slot) && !/^kin-(?:partner|wife|husband|boyfriend|girlfriend|fianc)/.test(m.slot) && !stale(m, now) && !mourned(m) && !over(m) && !mentionsDeath(m.fact) && !PRIVATE.test(m.fact) && !AGAINST_SELF.test(m.fact) && !AGAINST_PEOPLE.test(m.fact);
}

const NOT_NAMES = new Set(('later back when crazy old maybe sometime soon tomorrow tonight anytime whatever a an the not so just really very too quite here there fine good ok okay great bored tired sad happy lonely sick busy home ready late off out up down away ' +
  'he she it they we i you him her his hers their who which that this yours names also hungry sorry sure new back done well alright free single married engaged retired in at on and but by if from as going having feeling looking trying joking kidding serious ' +
  'yes yeah yep no nope nah never none nothing anything something anyone nobody somebody guess why what how idk dunno hi hey hello thanks please lol haha wait pass sir dr mr mrs ms miss actually called spelt spelled pronounced common unusual hard long short boring weird private secret irrelevant ' +
  'ugly fat fatty stupid dumb loser idiot worthless useless pathetic lost broken trash failure silly mad paranoid cynical baby babe daddy mommy mummy mum mom dad master mistress vegan vegetarian bus train car bike foot ' +
  'british american australian canadian irish english scottish welsh french german spanish italian portuguese dutch belgian swiss austrian swedish danish norwegian finnish polish czech hungarian romanian bulgarian greek turkish russian ukrainian indian pakistani bangladeshi chinese japanese korean thai vietnamese filipino filipina iranian persian iraqi lebanese egyptian moroccan african nigerian ghanaian kenyan somali mexican brazilian colombian peruvian cuban jamaican asian latina latino black white').split(' '));
/** "My brother Is an idiot", from somebody who likes capitals. */
const NOT_THEIR_NAMES = /^(?:is|was|has|had|does|did|said|says|loves|hates|likes|ate|always|never|died|got|went|came|made|just|would|can|could|keeps|gets|works|thinks|told|wants|who|and|called)$/i;

function isName(s) {
  return /^[\p{L}][\p{L}'-]{1,19}$/u.test(s) && !NOT_NAMES.has(s.toLowerCase().split('-')[0]);
}

/** Somebody else's words, or a thing that is not so. "I think I love jazz" is their own. */
const REPORTED = /\b(?:said|says?|saying|tells?|told|thinks?|thought|assumes?|reckons?|believes?|heard|pretend\w*|imagine|wish|if|whether|unless)\b[^.!?;]{0,14}$/i;
const THEIR_OWN = /(?<!\b(?:never|used to|didn't) )\bi(?:'d| must| have to| do)? (?:think|thought|say|said|guess|reckon|believe)(?: that)? $|\byou know(?: that)? $/i;

const TAIL = "((?: (?:on|in|at|next|this|tomorrow|today|tonight|with|to|for)\\b.{0,30}?)?)";
/** A day, or near enough: what a plan needs before it is worth asking about. */
const SOON = "((?:,? (?:on|in|at|next|this|tomorrow|today|tonight)\\b.{0,25}?))";
const EVENT = 'interview|exam|wedding|flight|presentation|trip|race|marathon|half marathon|party|audition|(?:driving |theory )test|concert|gig|show|match|deadline|holiday|vacation|first day|graduation|reunion|photo ?shoot|recital|hen do|stag do|housewarming|barbecue|(?:hair|nail|tattoo) appointment|(?:(?:big|work|team|board|client|staff|sales|zoom|important|scary|early|late|boring|long) )?meeting|date(?= on| tonight| tomorrow| this| next)';
const FAVOURITES = '(?:films?|movie|show|series|programme|book|author|poet|poem|play|musical|song|album|band|singer|artist|painter|painting|musician|composer|comedian|actor|actress|director|character|podcast|genre|music|food|meal|dish|dinner|breakfast|lunch|dessert|pudding|snack|sweets?|chocolate|cake|biscuit|crisps|cheese|pizza|pasta|sandwich|soup|sauce|spice|fruit|vegetable|veg|flavou?r|ice cream|drink|tea|coffee|restaurant|cafe|café|pub|colou?r|number|word|smell|flower|plant|tree|animal|bird|dinosaur|season|month|day|holiday|weather|place|city|country|town|beach|park|museum|walk|team|player|sport|game|hobby|subject|language|car|bike|shop|instrument|exercise|emoji)';
/** Whose meeting it is says a good deal. Of these, nothing. */
const MEETING = /\bmeeting\b(?!.*\bwith\b)|\bmeeting with (?:my |the |a )?(?:\w+ )?(?:boss|manager|team|clients?|tutor|supervisor|editor|agent|publisher|director|investors?)\b/i;
const OUTING = 'cinema|theatre|theater|beach|zoo|museum|gallery|park|pub|gig|concert|festival|party|wedding|match|game|show|play|opera|ballet|exhibition|market|seaside|coast|mountains|lakes?|countryside|barbecue|quiz|comedy night|restaurant|spa|reunion|fair|carnival|aquarium|theme park';
const TOWNS = "(?!(?:it|that|this|my|your|his|her|their|the|a (?:new|different|bigger|smaller|better|world|dream|bubble|constant|society))\\b(?! (?:uk|us|usa|states|country|countryside|coast|north|south|east|west|midlands|highlands|netherlands|middle of|suburbs|city|sticks))|hope|denial|chaos|strange|interesting|pyjamas|leggings|silence|peace)";
/** A job at one of these says nothing about the person's own health, faith or trouble. */
const WORKPLACE = /\b(?:hospitals?|clinics?|care home|hospice|surgery|psychiatric|cancer|oncology|midwife|counsell?or|therapist|physiotherapist|bank|prison|courts?|police|solicitor|lawyer|doctor|homeless|refugee|disability)\b/gi;
const NOT_LIKED = "(?!you\\b|u\\b|it\\b|too\\b|also\\b|as well\\b|both\\b|same\\b|one\\b|some\\b|more\\b|that\\b|this\\b|these\\b|those\\b|how\\b|when\\b|what\\b|yours?\\b|him\\b|her\\b|them\\b|me\\b|being\\b|people\\b|everyone\\b|everything\\b|nothing\\b|some(?:one|body)\\b|no ?(?:one|body)\\b|where\\b|talking (?:to|with|about)|chatting|to (?:know|see you|say|think|talk|be|hear|ask|admit|interrupt|bother)|the (?:way|idea|fact|look|sound)|my (?:" + KIN + "|ex|life|body|kids|family|parents)\\b)";
const HOBBY = "(?:(?:collect|bake|grow|brew|restore|knit|sew|paint|draw|crochet) (?!my|your|him|her|them|it|me|the|tired|up|old|apart|a (?:line|blank|bath))|write (?:poetry|poems|short stories|songs|fiction)|volunteer (?:at|for|with|in) |sing in |dance (?:in|with|at) |do (?:pottery|yoga|pilates|karate|judo|ballet|ceramics|improv|crosswords|jigsaws|martial arts|parkrun|stand[- ]?up|photography)|speak (?!to|with|up|for|my|about|out|like|from))";

/**
 * @param {string} text what the visitor typed
 * @param {Date} [now]
 * @param {Object} [known]
 * @param {string} [known.zone] the name of their time zone, as their page sent it
 * @param {{slot: string, fact: string}[]} [known.memories]
 * @param {{who: string, body: string}[]} [known.history] oldest first
 * @returns {{name: string|null, facts: {slot: string, fact: string}[]}}
 */
export function learn(text, now = new Date(), { zone, memories = [], history = [] } = {}) {
  const said = written(text);
  const day = theirDay(now, zone);
  const facts = [];
  let name = null;

  const keep = function (slot, fact) {
    const whole = tidy(fact);
    if (whole.length < 6 || whole.length > 160 || check(whole) || AGAINST_SELF.test(whole) || AGAINST_PEOPLE.test(whole)) return;
    if (PRIVATE.test(slot === 'job' ? whole.replace(WORKPLACE, '.') : /interview$/.test(slot) ? whole.replace(/\b(?:bank|hospital|clinic|care home)\b/i, '.') : whole)) return;
    let id = short(slot, 80);
    const them = subject({ slot: id, fact: whole });
    const old = memories.find(function (m) { return m.slot === id; });
    // A second brother is not the first one's new name.
    if (them && old && new RegExp('^(?:' + SEVERAL + ')$').test(them.kind) && !old.fact.includes(' ' + them.names[0])) id = short(id + '-' + slug(them.names[0]), 80);
    else if (old && mourned(old)) return;
    // Asked what he was like, they say "my dad John was a fisherman". He is still dead.
    const about = them ? null : ABOUT_ONE.exec(whole);
    if (about && memories.some(function (m) { return mourned(m) && new RegExp('\\b(?:' + alike(about[1].toLowerCase()) + ')\\b').test(m.fact); })) return;
    if ((them || about) && !/\bnew\b/i.test(said) && history.some(function (m) { return m.who === 'you' && lost(m.body, [{ slot: id, fact: whole }]).length; })) return;
    if (facts.length < 3 && !facts.some(function (f) { return f.slot === id; })) facts.push({ slot: id, fact: whole });
  };
  const find = function (source, flags, then) {
    for (const m of said.matchAll(new RegExp(source, flags + 'g'))) {
      const before = said.slice(0, m.index);
      if (!REPORTED.test(before) || THEIR_OWN.test(before)) then(m);
    }
  };

  /* what to call them */
  const nickname = function (s) { if (!name && isName(s) && !PRIVATE.test(s) && !check(s)) name = named(s); };
  // Somebody can be called Christian. "I'm Gay" and "call me Broke" are not names.
  find("\\bmy name(?:'?s| is)(?: actually| really)? ([\\p{L}'-]+)", 'iu', function (m) { if (!name && isName(m[1]) && !check(m[1])) name = named(m[1]); });
  find("(?:^|[.!?,;] ?|\\b(?:and|but|so|just|please|can|friends|mates) )(?:call me|i go by) ([\\p{L}'-]+)", 'iu', function (m) { nickname(m[1]); });
  // "I'm Sam" only at the start, with a capital, and with nothing run on: "I'm Tired" is a mood.
  find("^(?:(?:[Hh]i|[Hh]ey|[Hh]ello|[Hh]iya|[Yy]o|[Gg]ood (?:morning|afternoon|evening))(?: [\\p{L}'-]+)?[,!. ]+)?(?:[Ii]'m|[Ii] am) ([A-Z][\\p{L}'-]+)(?:,? (?:here|by the way|btw|(?:nice|good|pleased) to meet you|and you|how are you|what'?s your name)){0,8}(?:[.!?]*$|[.!,] )", 'u', function (m) { nickname(m[1]); });
  const last = history.filter(function (m) { return m.who === 'them'; }).pop();
  if (last && /\bwhat (?:should|do|can) i call you\b/i.test(last.body)) {
    find("^(?:(?:oh|um+|well|it's|its|i'm|just)[ ,]+){0,8}([\\p{L}'-]+)(?:,? (?:please|is fine|will do|works))?[.!]*$", 'iu', function (m) { nickname(m[1]); });
  }

  const past = lost(said, memories);
  if (past.length || mentionsDeath(said)) return { name, facts: past };
  const quick = plain(said);
  const noJob = /\bi(?:'ve| have| was| just| got| been){0,8} (?:fired|sacked|laid off|let go|made redundant)\b|\bi(?:'ve| have)?(?: just)? (?:lost|quit) my job\b|\b(?:they|he|she|work) (?:let me go(?=$|[.,!?]| (?:today|yesterday|this|last|because|after|from|with)\b)|fired me\b|sacked me\b)/.test(quick) && !NOT_THIS_JOB.test(quick) && !NOT_SO.test(quick);
  const job = memories.find(function (m) { return noJob && m.slot === 'job' && !over(m); });
  if (job) facts.push({ slot: job.slot, fact: ended(job.fact, ', until it ended') });
  const plan = memories.find(function (m) { return isPlan(m) && !over(m) && calledOff(quick, m); });
  if (plan) facts.push({ slot: plan.slot, fact: ended(plan.fact, ', which was called off') });
  const ex = memories.find(function (m) { return apart(quick, m); });
  if (ex) facts.push({ slot: ex.slot, fact: ended(ex.fact.replace(' is called ', ' was called '), ', until you broke up') });
  if (facts.length) return { name, facts };

  // "Do you like my dog Biscuit?" tells it something. "Do I like jazz?" does not.
  const asking = /\?\s*$/.test(said) && /^(?:(?:and|so|but) )?(?:do|does|did|am|are|is|was|what|who|where|when|why|how|can|could|should|would|will)\b/i.test(said);

  if (!asking) {
    const I = "\\b(?:i|we) (?:(?:also|still|just|now|currently|mostly|really|usually|actually) ){0,8}";
    const IM = "\\b(?:i'm|i am|we're|we are) (?:(?:also|still|just|now|currently|actually) ){0,8}";

    /* work and study */
    find(I + "(work (?:(?:nights|days|shifts|part[- ]time|full[- ]time|freelance|remotely|mostly) ){0,8}(?:as|for|at|in)) (?!the (?:morning|evening|afternoon|night)|night|weekends|home|\\d|an hour)(.{2,45}?)" + END, 'i', function (m) { if (m[2] !== 'it') keep('job', 'you ' + m[1].toLowerCase() + ' ' + turned(m[2])); });
    find(IM + '(an? )((?:[\\w-]+ ){0,2}?(?:' + JOBS + ')(?: (?:' + JOBS + "))?)\\b(?!'s| at heart)( in training| for .{3,25}?(?=$|[.,!?]))?", 'i', function (m) { keep('job', "you're " + m[1].toLowerCase() + m[2] + (m[3] || '')); });
    find("\\bi've been (an? )((?:[\\w-]+ ){0,2}?(?:" + JOBS + ')(?: (?:' + JOBS + "))?)\\b( (?:for|since) .{3,20}?)" + END, 'i', function (m) { keep('job', "you've been " + m[1].toLowerCase() + m[2] + m[3]); });
    find(I + '((?:drive|teach|fix|sell|build|make|design|clean|write|paint) .{2,35}?) for a living', 'i', function (m) { keep('job', 'you ' + turned(m[1]) + ' for a living'); });
    find(I + "((?:run|own|manage) (?:an? |the |my own |our own )(?:[\\w'-]+ ){0,3}?(?:shop|store|café|cafe|pub|bar|restaurant|bakery|salon|studio|business|company|gallery|farm|garage|hotel|b&b|stall|nursery|agency))\\b", 'i', function (m) { keep('job', 'you ' + turned(m[1])); });
    find("(?:^|\\bi(?:'ve| have)? )(?:just |recently )?(?:started|got) (?:a |my )?new job (as|at|in|with) (.{3,40}?)" + END, 'i', function (m) { keep('job', 'you have a new job ' + m[1].toLowerCase() + ' ' + turned(m[2])); });
    find(IM + '(?:(training|studying) to be|training as) (an? .{3,35}?)' + END, 'i', function (m) { keep('study', "you're training to be " + turned(m[2])); });
    find("(?:" + IM + '|\\bi )(?:studying|study) (?!to be|at|in|right|now|hard|late|tonight|today|tomorrow|all|for)(.{3,40}?)' + END, 'i', function (m) { keep('study', "you're studying " + turned(m[1])); });
    find(IM + 'in my ((?:first|second|third|fourth|final|last) year (?:of|at) (?:' + COURSE + ')(?: \\w+){0,3}?)' + END, 'i', function (m) { keep('study', "you're in your " + turned(m[1])); });

    /* where */
    find("(?:" + I + "live|" + IM + "(?:living|based)|\\bi'm (?:originally )?from [^.!?]{3,40}? (?:but|and) (?:i )?(?:now )?live|\\bme and my \\w+ live) (in|near|by|on) (.{3,40}?)(?: now)?" + END, 'i', function (m) {
      const at = m[1].toLowerCase();
      if (at === 'by' && !/^the (?:sea|river|beach|canal|lake|coast|park|woods)\b/i.test(m[2])) return;
      if (at === 'on' && !/^(?:an?|the) (?:[\w-]+ )?(?:boat|narrowboat|houseboat|farm|island|coast|hill|isle|outskirts|edge)\b/i.test(m[2])) return;
      if (at === 'by' || new RegExp('^' + TOWNS, 'i').test(m[2])) keep('home', 'you live ' + at + ' ' + turned(m[2]));
    });
    find("\\bi(?:'ve| have) (?:always )?lived in " + TOWNS + "(.{3,40}?) (?:for|since|all my life)\\b", 'i', function (m) { keep('home', 'you live in ' + turned(m[1])); });
    if (!/\b(?:as a (?:kid|child)|when i was|years ago|used to)\b/i.test(said)) {
      find("\\b(?:i|we)(?:'ve| have|'re| are)? ?(?:just |recently |finally )?moved to " + TOWNS + '(.{3,40}?)(?: (?:last|this|in|on|a|about|two|three|recently|yesterday|from|with|for)\\b.*)?' + END, 'i', function (m) { keep('home', 'you moved to ' + turned(m[1])); });
    }
    find("(?:" + IM + "|\\bi come |\\bi )(?:originally )?(?:from |(?=grew up))(?!work|the (?:gym|shop|office|future|ghetto)|(?:an?|my) (?!(?:small |little |tiny )?(?:town|village|farm|island)))(grew up in )?(.{3,40}?)" + END, 'i', function (m) {
      if (m[1] || /from $/i.test(m[0].slice(0, m[0].length - m[2].length))) keep('from', (m[1] ? 'you grew up in ' : "you're from ") + turned(m[2]));
    });

    /* birthdays, favourites, food */
    const born = function (when) { const on = birthday(when, day); if (on) keep('birthday', 'your birthday is ' + on); };
    find("\\bmy birthday(?: is|'s)(?: on)? (.{3,25}?)" + END, 'i', function (m) { born(/day$/i.test(m[1]) && !/^on /i.test(m[1]) ? 'on ' + m[1] : m[1]); });
    find("\\b(?:it's my birthday|i(?:'m)? turn(?:ing)? \\d\\d) ((?:on )?\\w+day|tomorrow|today|on .{3,15}?)" + END, 'i', function (m) { born(m[1]); });
    find('(?:^|[.!?,;] ?|\\bmy (?:all[- ]time )?|\\band )(?:fav|fave|favou?rite) ((?:[\\w-]+ ){0,2}?' + FAVOURITES + '(?: of all time| ever)?) (?:is|are|has to be|would be) (?!you\\b|your\\b|that|this|it\\b|none|a secret|when|how|probably)(.{2,45}?)' + END, 'i', function (m) { keep('favourite-' + slug(m[1]), 'your favourite ' + m[1] + ' is ' + turned(m[2])); });
    find(IM + "(vegan|vegetarian|pescatarian)\\b|\\bi don't eat (meat|fish)\\b", 'i', function (m) { keep('food', m[1] ? "you're " + m[1].toLowerCase() : "you don't eat " + m[2].toLowerCase()); });

    /* what they do */
    find("\\b(?:i'm|i am|i've been|i've started) (?:trying to )?learn(?:ing)? (?!a lot|loads|lots|so much|not|from|the hard way|about you|(?:how )?to (?:live|cope|walk|love|let|accept|trust|be|deal|manage|say no|stand|forgive))((?:to |how to )?.{3,35}?)" + END, 'i', function (m) { keep('learning', "you're learning " + turned(m[1])); });
    find(IM + "teaching myself (?:to |how to )?(.{3,35}?)" + END, 'i', function (m) { keep('learning', "you're teaching yourself " + (/ to $/i.test(m[0].slice(0, -m[1].length)) ? 'to ' : '') + turned(m[1])); });
    find(I + 'play (?:the )?(?!it\\b|that|with|for|up|along|around|dead|dumb|hard|safe|tricks|by|games?\\b(?! dev)|a (?:role|part|game)|the (?:system|field|part))(.{3,30}?)' + END, 'i', function (m) { if (!/^(?:the )?(?:badly|terribly|awfully|well|better|worse|every|most|alone|after|before|a (?:bit|lot|little))\b/i.test(m[1])) keep('plays', 'you play ' + turned(m[0].replace(/^.*?play /i, ''))); });
    find(I + '(' + HOBBY + '.{0,40}?)' + END, 'i', function (m) { keep('likes-' + slug(m[1]), 'you ' + turned(m[1])); });
    find(IM + "((?:writing|building|restoring|making) an? (?:[\\w-]+ )?(?:novel|book|play|screenplay|album|game|app|shed|boat|guitar|table|quilt|treehouse)|in an? (?:[\\w-]+ )?(?:choir|band|orchestra|book club|drama group|running club|football team))\\b", 'i', function (m) { keep('likes-' + slug(m[1]), "you're " + turned(m[1])); });
    find("\\bi've (?:just |recently )?(taken up|got into|started) ((?:going to the gym|running|swimming|climbing|bouldering|cycling|hiking|yoga|pilates|gardening|baking|knitting|sewing|painting|drawing|crochet\\w*|pottery|boxing|karate|photography|dancing|cooking|surfing|birdwatching|chess))\\b", 'i', function (m) { keep('likes-' + slug(m[2]), "you've " + m[1].toLowerCase() + ' ' + m[2]); });
    find(IM + '(an? (?:total |real |big |proper |bit of a )?(?:night owl|early bird|morning person|gamer|bookworm|foodie|homebody|film buff|history buff|plant person|coffee snob|tea person|coffee person|dog person|cat person))\\b', 'i', function (m) { keep('likes-' + slug(m[1]), "you're " + m[1].toLowerCase()); });
    find("\\b(?:i(?:'d love| want|'d like) to ((?:visit|see|go to|travel|learn|open|write|run|climb|build) .{3,40}?(?: one day| some ?day))|my dream is to (?!(?:not|never|die|disappear|stop|be (?:dead|gone|nothing|nowhere))\\b)(.{4,45}?))" + END, 'i', function (m) { keep('likes-' + slug(m[1] || m[2]), m[1] ? 'you want to ' + turned(m[1]) : 'your dream is to ' + turned(m[2])); });

    /* plans */
    find("(?:\\b(?:i have|i've got|i got|i've|we have|we've got|got)|^got) (?:an? |my |our |the )((?:[\\w'-]+ ){0,2}?(?:" + EVENT + '))' + TAIL + END, 'i', function (m) {
      if (/meeting$/i.test(m[1]) && (!MEETING.test(m[1] + m[2]) || !/^(?:\w+ )?meeting$/i.test(m[1]))) return;
      keep('plan-' + slug(m[1]), 'you have ' + (/^[aeiou]/i.test(m[1]) ? 'an ' : 'a ') + m[1] + turned(dated(m[2], day)));
    });
    find('(?:^|[.!?,;] ?)((?:(?:job|big|birthday|dinner|work|house|band|pub|first) )?(?:' + EVENT + '))' + SOON + END, 'i', function (m) { if (!/meeting$/i.test(m[1])) keep('plan-' + slug(m[1]), 'you have ' + (/^[aeiou]/i.test(m[1]) ? 'an ' : 'a ') + m[1].toLowerCase() + turned(dated(m[2], day))); });
    find('(?:\\b(?:my|our) |^)((?:[\\w-]+ )?(?:' + EVENT + ')) (is|starts|begins)' + SOON + END, 'i', function (m) { keep('plan-' + slug(m[1]), 'your ' + m[1] + ' ' + m[2].toLowerCase() + turned(dated(m[3], day))); });
    find("\\bi(?:'m)? start(?:ing)? (my|a) new job" + SOON + END, 'i', function (m) { keep('plan-new-job', 'you start ' + turned(m[1]) + ' new job' + dated(m[2], day)); });
    find('(?:' + IM + '|^)(getting (?:an? |our |another )(?:new )?(?:[\\w-]+ )?(?:' + PET + ')|moving (?:house|flat|home)|running (?:an?|the) (?:[\\w-]+ ){0,2}?(?:marathon|10k|5k|race|half)|(?:seeing|meeting|having (?:dinner|lunch) with) my (?:' + KIN + '))' + SOON + END, 'i', function (m) { keep('plan-' + slug(m[1]), "you're " + turned(m[1]) + turned(dated(m[2], day))); });
    find('\\bmy (' + KIN + ")(?:'s| is) (getting married|coming to (?:stay|visit)|coming(?: (?:over|round|home))?|visiting)" + SOON + END, 'i', function (m) { keep('plan-' + slug(m[1] + ' ' + m[2]), 'your ' + m[1].toLowerCase() + ' is ' + m[2].toLowerCase() + turned(dated(m[3], day))); });
    find("(?:" + IM + "|^)(going to|going|moving to|flying to|travell?ing to|visiting|off to) ([\\p{L} ,'-]{3,30}?)((?: (?:on|in|next|this|tomorrow|for)\\b.{2,25}?))" + END, 'iu', function (m) {
      const to = m[1].toLowerCase();
      const place = m[2].replace(/^(?:the|an?|my|our) /i, '');
      const fun = /^(?:on holiday|camping|hiking|skiing|climbing|sailing|surfing|fishing|cycling|snowboarding|kayaking|backpacking|travelling|glamping|shopping|dancing)$/i.test(m[2]);
      if (to === 'going' ? !fun : (to === 'going to' || to === 'visiting') && !/^\p{Lu}/u.test(place) && !new RegExp('^(?:[\\w-]+ ){0,2}(?:' + OUTING + ')$', 'i').test(place) && !(to === 'visiting' && new RegExp('^(?:' + KIN + ')(?: in \\w+)?$', 'i').test(place))) return;
      if (/^(?:bed|work|sleep|school|the (?:gym|shops?|toilet|loo|doctor'?s?|dentist))$/i.test(m[2])) return;
      keep('trip', "you're " + to + ' ' + turned(m[2]) + turned(dated(m[3], day)));
    });
    find("\\b(?:[Ii]'m |been )(?:currently )?(reading|watching) (?!TV|BBC)([\\p{Lu}\\d].{2,40}?)" + END, 'u', function (m) { keep('plan-' + m[1], "you're " + m[1] + ' ' + m[2]); });
  }

  /* who they live alongside */
  const CALLED = "(?:'?s name(?:'s| is)|'?s (?:called|named)|,? (?:who )?is (?:called|named)|,? called|,? named) ([\\p{L}'-]+)";
  const LITTLE = '(?:(?:new|little|big|lovely|beautiful|silly|naughty|lazy|rescue|gorgeous|black|white|ginger|grey|fat) )?';
  // "My dad John was a fisherman" is how people speak of somebody who is gone.
  const was = function (m) { return new RegExp('^(?:' + ELDERS + '|' + PARTNER + '|' + PET + ')$', 'i').test(m[1]) && /^ (?:was (?:an?|the|my|always|so|such|born)|used to|would always)\b/i.test(said.slice(m.index + m[0].length)); };
  const has = function (prefix) {
    return function (m) {
      if (!isName(m[2]) || NOT_THEIR_NAMES.test(m[2]) || was(m)) return;
      const kind = m[1].toLowerCase();
      if (prefix === 'pet') keep('pet-' + slug(m[2]), 'you have a ' + kind + ' called ' + named(m[2]));
      else keep('kin-' + slug(kind), 'your ' + kind + ' is called ' + named(m[2]));
    };
  };
  find('\\b(?:my|our) ' + LITTLE + '(' + PET + ')' + CALLED, 'iu', has('pet'));
  find('\\b(?:[Mm]y|[Oo]ur) ' + LITTLE + '(' + PET + "),? ([A-Z][\\p{Ll}]{1,14})\\b", 'u', has('pet'));
  find("\\b(?:i have|i've got|i got|i've|we have|we've got|we've|got|(?<=\\b(?:have|got|i've) .{3,60})and) (a|an|two|three|four|five|six) ((?!hot )(?:[\\w-]+ )?(?:" + PET + ")e?s?)(?:,? (?:called|named) ([\\p{L}'-]+(?:(?: and |, ?(?:and )?)[\\p{L}'-]+){0,2})|(?=$|[.!?,)]| (?:who|that|which|and|with|now|already|at home|too|but|so|she|he|they|as well)\\b))", 'iu', function (m) {
    // "Two cats, Miso and Nori"
    const after = m[3] ? null : /^,? ?(\p{Lu}[\p{Ll}]+)(?: and (\p{Lu}[\p{Ll}]+))?(?=$|[.,!?])/u.exec(said.slice(m.index + m[0].length));
    const called = (m[3] ? m[3].split(/ and |, ?(?:and )?/) : after ? [after[1], after[2]] : []).filter(function (n) { return n && isName(n) && !NOT_THEIR_NAMES.test(n); }).slice(0, 2).map(named).join(' and ');
    keep('pet-' + slug(called || m[2]), 'you have ' + m[1].toLowerCase() + ' ' + m[2].toLowerCase() + (called ? ' called ' + called : ''));
  });
  find('\\b(?:my|our) (' + KIN + ')' + CALLED, 'iu', has('kin'));
  find('\\b(?:[Mm]y|[Oo]ur) (' + KIN + "),? ([A-Z][\\p{Ll}]{1,14})\\b", 'u', has('kin'));

  if (!asking) {
    find("\\bi (?:(?:really|absolutely|just|do|still|also|quite|totally|honestly) ){0,8}(love|adore|enjoy|like|prefer|hate|can't stand|cannot stand|don't like) " + NOT_LIKED + '(.{3,45}?)' + END, 'i', function (m) {
      const verb = m[1].toLowerCase();
      const against = /hate|stand|don't/.test(verb);
      // What they hate about themselves, about somebody near them or about being alone is not a preference.
      if (against && /^(?:my|our)\b(?! (?:job|commute|flat|car|phone|laptop)\b)|\b(?:alone|lonely)\b/i.test(m[2])) return;
      keep((against ? 'hates-' : 'likes-') + slug(m[2]), 'you ' + (verb === 'cannot stand' ? "can't stand" : verb) + ' ' + turned(m[2]));
    });
    find("\\b(?:i'm|i am) (?:(?:really|very|super|so|totally) )?(into|obsessed with|(?:not )?an? (?:big |huge |massive )?fan of) " + NOT_LIKED + '(.{3,40}?)' + END, 'i', function (m) { keep((/^not/i.test(m[1]) ? 'hates-' : 'likes-') + slug(m[2]), "you're " + m[1].toLowerCase() + ' ' + turned(m[2])); });
    find("(?:^|\\bi'm (?:an? )?)(big|huge|massive|lifelong) ([\\p{L}' ]{3,30}?) fan\\b", 'iu', function (m) { keep('likes-' + slug(m[2]), "you're a " + m[1].toLowerCase() + ' ' + turned(m[2]) + ' fan'); });
  }

  /* in their own words */
  find("(?:^|[.!?,;] ?|\\b(?:please|and|but|so|also|just) )(?:remember|do ?n.t forget|make a note)(?:,)? (?:this: |that |this, )?((?:my|i|i'm|i've|we|our)\\b.{4,130}?)[.!]*$", 'i', function (m) {
    if (/\?|\b(?:you|your|u|ur)\b/i.test(m[1]) || !/^(?:i|we)\b|(?: \S+){2}/i.test(m[1])) return;
    const fact = turned(m[1].charAt(0).toLowerCase() + m[1].slice(1));
    // "Remember my dog is called Biscuit" is all in the facts above already.
    const had = facts.map(function (f) { return f.fact; }).join(' ').toLowerCase();
    if (!facts.length || !fact.toLowerCase().split(/[^\p{L}\p{N}]+/u).every(function (w) { return w.length < 4 || w === 'your' || w === 'like' || had.includes(w); })) keep('said-' + short(slug(m[1]), 30), fact);
  });
  return { name, facts };
}

const STOP = new Set('the a an you your my i me is are do does did what who whats whos remember about of to in on and have has called name tell know that it this was were with for'.split(' '));
/** The words people ask with, where they are not the words it is kept under. */
const ASKS = [[/\bdo i do\b|\bi work\b|\bmy work\b/, /^job$/], [/\bi live\b/, /^home$/], [/\bi from\b/, /^from$/], [/\b(?:i|we) (?:going|flying|moving|visiting)\b/, /^trip$/], [/\bi (?:like|love|enjoy)\b|\bi'm into\b/, /^(?:likes|favourite)-/], [/\bi (?:hate|not like|dislike|can't stand)\b/, /^hates-/], [/\bi play\b/, /^plays$/], [/\bi (?:study|studying|learning)\b/, /^(?:study|learning)$/], [/\bi eat\b/, /^food$/], [/\bmy (?:pets?|animals)\b/, /^pet-/]];

/** Which kept facts a question is about, best first. */
export function matching(text, memories) {
  const said = plain(text);
  const asked = ASKS.filter(function (a) { return a[0].test(said); }).map(function (a) { return a[1]; });
  const words = said.split(/[^\p{L}\p{N}']+/u).map(function (w) { return w.replace(/'s$/, ''); }).filter(function (w) { return w.length > 2 && !STOP.has(w); });
  return memories.map(function (m) {
    const fact = ' ' + plain(m.slot.replace(/-/g, ' ') + ' ' + m.fact) + ' ';
    return { m, n: (asked.some(function (slot) { return slot.test(m.slot); }) ? 2 : 0) + words.filter(function (w) { return fact.includes(' ' + w) || (w.endsWith('s') && fact.includes(' ' + w.slice(0, -1))); }).length };
  }).filter(function (x) { return x.n > 0; }).sort(function (a, b) { return b.n - a.n; }).map(function (x) { return x.m; });
}
