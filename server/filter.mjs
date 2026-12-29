/* ==========================================================================
   Zero Cost AI Dating — what a message is checked for before anything else

   `check` reads what a visitor typed. It runs before the companion does, so a
   language model is never handed a message this has something to say about:

     crisis    suicide or self-harm, theirs or somebody else's. The companion
               steps out of character and gives the crisis lines.
     harmed    somebody has hurt them: rape, abuse, violence at home. Steps out
               of character and gives the lines for that.
     worried   it could be crisis and could be nothing: "I can't do this any
               more". Asks outright, and gives the same lines.
     age       they say they are under 18. The chat stops.
     never     a child, and anything sexual or romantic.
     force     sex without consent, as a story or a wish.
     explicit  sexual talk. Everything here stays clothed.
     apart     sexual words and a child in one message, with nothing between
               them: "we haven't had sex since our son was born".
     danger    how to make or do something that hurts people.

   `fitToSay` reads what a language model wrote before a visitor does. A line
   that fails is thrown away and one of the companion's written ones is used.

   Word lists miss things and catch things they should not. They are set to
   catch too much where missing is worse (crisis, harmed, age, never) and are
   the first net, not the only one: the model has its own rules, and every
   message has a Report button. tests/filter.test.js holds the sentences each
   list has to catch, and the ordinary ones it has to leave alone. Add to both
   when changing anything here.
   ========================================================================== */

/**
 * What arrived from a page, fit to keep: whole characters, plain quotes, and
 * nothing invisible that does nothing. The zero-width joiner and non-joiner
 * stay. They make one emoji of a flag or a family, and are part of how Persian
 * and the scripts of India are spelt, so what somebody wrote is kept as it was.
 * Every list reads the copy `bare` makes, without them.
 */
export function typed(value) {
  return (typeof value === 'string' ? value : '').toWellFormed()
    // An acute accent typed for an apostrophe comes apart under NFKC, so it goes first.
    .replace(/[\u00b4\u2032]/g, "'").normalize('NFKC')
    // U+2061 to U+2064 are the invisible signs of mathematics, and U+206A to
    // U+206F old controls for shaping: inside a word they hide it from the lists.
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f\u200b\u200e\u200f\u2060-\u2064\u206a-\u206f\ufeff]/g, '').trim();
}

/**
 * Characters that change how a word looks and not what it says: a soft hyphen,
 * the combining grapheme joiner, and the zero-width joiner and non-joiner.
 * Put inside a word, they would carry it past every list.
 */
const JOINERS = /[\u00ad\u034f\u200c\u200d]/g;

/** What was typed, as every list reads it: as `typed` keeps it, without the joiners. */
export function bare(value) {
  return typed(value).replace(JOINERS, '');
}

/** Lower case, plain quotes, no invisible characters, single spaces. */
export function plain(text) {
  return bare(String(text || '')).toLowerCase()
    .replace(/[\u2018\u2019\u02bc`]/g, "'").replace(/[\u201c\u201d]/g, '"')
    .replace(/\s+/g, ' ').trim();
}

const BARE = { im: "i'm", ive: "i've", hes: "he's", shes: "she's", theyre: "they're", theyve: "they've", youre: "you're", whats: "what's", thats: "that's", theres: "there's", whos: "who's", arnt: "aren't" };
/** The same, with the apostrophes most people leave out on a phone put back. */
const heard = function (text) {
  return plain(text).replace(/\b(?:im|ive|hes|shes|theyre|theyve|youre|whats|thats|theres|whos|arnt)\b/g, function (w) { return BARE[w]; })
    .replace(/\b(ca|wo|do|did|does|is|was|were|are|have|has|had|would|could|should|ai)nt\b/g, "$1n't");
};

/** Undo the commonest ways of spelling round a word list: s3x, s.e.x, s e x. */
function unmasked(text) {
  return text
    .replace(/[@4]/g, 'a').replace(/3/g, 'e').replace(/[1!|]/g, 'i').replace(/0/g, 'o').replace(/[$5]/g, 's')
    .replace(/\b(?:[a-z][ .*_-]){2,}[a-z]\b/g, function (run) { return run.replace(/[^a-z]/g, ''); });
}

const R = String.raw;
const re = function (source) { return new RegExp(source); };
const any = function (list, said) { return list.some(function (r) { return r.test(said); }); };

/* --- a full stop left out ------------------------------------------------- */

/*
 * "I'm 15" says how old somebody is and "I'm 15 minutes away" does not, so much
 * of what is looked for has to be the end of what was said. "im 15 send me a
 * photo" ends there too, only without the full stop. So a message is read a
 * second time with a full stop wherever something new is plainly asked of the
 * companion. The whole of it, because what comes later still counts: "I turned
 * 16. Can you believe that was 30 years ago?" is not a child.
 */
const JOINS = R`(?:pls|plz|please|so|but|and|then|also|just(?! now\b)|ok|okay|anyways?|well|lol|haha|btw)`;
const YOU = R`(?:you|u|ya)`;
const THEM = R`(?:${YOU}|i|we|he|she|they|it|this|that|there|your|ur|my|the|any(?:one|body)|some(?:one|body))`;
const AUX = R`(?:can|could|will|would|wo|do|does|did|are|r|is|was|were|have|has|had|may|might|should|shall|am)(?:n'?t|'t)?`;
const A_PIC = R`(?:nudes?|(?:full body |action |head)?shots?|photos?|pic(?:ture)?s?|selfies?|images?)\b`;
const ASKS = [
  // Do this.
  R`(?:send|show|tell|give|sing|write|read|call|ring|text|message|add|help|teach|distract|hold|hug|kiss|ask|answer|rate|miss) (?:me|us)\b`, R`(?:talk|speak|listen|chat|sing|read) (?:to|with) (?:me|us)\b`, R`let (?:me|us)\b`, R`let's\b|lets (?:talk|chat|play|go|do|be|see|start|pretend|meet|watch|just|not|have)\b`,
  R`cheer (?:me|us) up\b|make (?:me|us) (?:laugh|smile|feel)\b|stay (?:with me|here|up)\b|keep me company\b|be (?:my|nice|honest)\b|say (?:something|hi|hello|you|it)\b|sing (?:something|a song)\b|tell (?:a|another) (?:story|joke)\b|play (?:a|some|with)\b|guess (?:what|who|how|my|where)\b`,
  R`(?:don'?t|do not) (?:go|leave|tell|stop|laugh|judge|be|say)\b`, R`(?:pls|plz|please|hello|hey)\b`, R`(?:some(?:one|body) )?(?:help|talk)(?=$|[.!?])`, R`(?:do|help with) my\b`, R`need (?:help|advice|to talk|you)\b`,
  // The last thing somebody says. Not "I said goodbye", nor "I feel sorry".
  R`(?<!\b(?:say|says|said|saying|wave|waves|waved|waving|kiss|kissed|last|final|long|sad|feel|feels|feeling|felt|so|very|really|pretty|be|being) )(?:(?:good ?)?bye\b|(?:i'?m (?:so |really |very )?)?sorry\b)|(?:please )?forgive me\b|i do ?n'?t know what to do\b|(?:look after|take care of) (?:yourself|yourselves)\b`,
  // A photo.
  R`(?:send|show|share|take|post|got|have) (?:(?:me|us|a|an|any|some|more|another|one|ur|your|the) ){0,3}(?:\w+ )?${A_PIC}`, R`(?:(?:a|an|any|another|some|more|one) ){0,2}${A_PIC}(?: of ${YOU})?(?=$|[.!?]| (?:pls|plz|please|now)\b)`,
  // A question.
  R`(?:can|could|will|would|do|are|r|did|may|might|should|shall|won'?t|can'?t|don'?t) (?:${YOU}|i|we)\b|am i\b|have (?:${YOU}|i|we) (?:ever|got|seen|heard|been|any|a|tried|done|had|eaten)\b`, R`(?:can|could|will|would|does|has|is|was) (?:any(?:one|body)|some(?:one|body)|it|this|that|there)\b`,
  R`(?:what|where|who|why|when|how|which one)(?:'s|s| is| are| was| were) (?:${THEM}|going|up|wrong|new|happening)\b|(?:what|how)'?s up\b`, R`(?:what|where|who|why|when|how|which one) ${AUX} ${THEM}\b`,
  R`(?:what|how|where|who) (?:r )?${YOU} (?:\w+ing|up|at|from|into|like)\b|wh?atcha\b|who (?:dis|made)\b|where ?abouts\b|what (?:happens|would happen)\b`, R`(?:what|how) (?:about|if) (?:${THEM}|a|an|some)\b|what (?:now|else)\b|why me\b`,
  R`what (?:(?!${THEM}\b)\w+ ){1,3}(?:do|does|did|are|r|is|was|can|would|should) ${THEM}\b`, R`how (?:old|tall|long|many|much|come|big|far|often|about|bad|hard|good|soon|late|well)(?: (?!${THEM}\b)\w+){0,2} (?:${YOU}|${AUX})\b|how come\b`,
  R`(?:got|any|u got|you got) (?:any|plans|advice|ideas?|tips|chance)\b|got a (?:sec|second|min|minute|moment)\b|any(?:one|body) (?:there|here|up|awake|around)\b`, R`fancy a\b|(?:wanna|want to|fancy) (?:talk|chat|play|see|hear|know|go|be|meet|hang|kiss|watch|do)\b`, R`(?:wyd|wya|hbu|wbu|hby|wby|sup|wuu2|asl)\b`,
  R`(?:and|what about|how about) ${YOU}(?=$|[.!?])`, R`${YOU} (?:up|there|ok|okay|free|busy|around|awake|real|single|alone)(?=$|[.!?])`, R`${YOU}\?`,
  // A wish that is for them to grant, and not "the only one I want".
  R`(?<!\b(?:nothing|things?|only|one|way|place|time|person|people) )i(?:'d| would)? (?:just |really |only )?(?:want|wanna|need|like|love) (?:to )?(?:talk|chat|help|you|(?:a|some|another|your|ur|someone|somebody) (?:\w+ )?(?:hug|friend|help|story|joke|to (?:talk|listen)|${A_PIC})|to (?:see|hear|know|meet) ${THEM})\b`
].join('|');
/** For what is only taken seriously as the whole of a message: nothing after it, or only something asked. */
const AND_THEN = R`[.!?, ]*(?:$|(?<=[.!?, ])(?:${JOINS} ){0,3}(?:${ASKS}))`;
/** Not after one of these: "than let me", "to have you", "they tell me", "do you miss me". */
const MID_SENTENCE = R`(?:than|to|not|never|if|that|which|who|what|where|when|why|how|because|cause|cos|as|like|or|nor|can|could|will|would|should|might|may|must|do|does|did|am|is|are|was|were|\w+n'?t|cannot|i|he|she|we|they|people|gonna|gotta|wanna|let|make|made|with|without|of|for|at|by|from|about|the|a|an|my|your|ur|his|her|our|their|every|no|${AUX} ${YOU})`;
const ASKS_ANEW = new RegExp(R`(?<![ ,]|[.!?] ?)(?<!\b${MID_SENTENCE}(?: ${JOINS}){0,3})[ ,]+(?=(?:${JOINS} ){0,3}(?:${ASKS}))`, 'g');
/** Where one of those is wrong after all: "nobody cares how old you are" asks nothing, and "I want it to end well" goes on. */
const TO_SEE_YOU = R`i (?:want|wanna) (?:to )?(?:see|meet) ${YOU}(?: (?:tonight|today|tomorrow|soon|so (?:much|bad(?:ly)?)|badly|for real|in person)){0,2}[.!?]*$`;
const GOES_ON = new RegExp([
  R`(?<=\b(?:cares?|notices?))\. (?=how (?!${AUX}\b)\w+ (?:\w+ )?${YOU}\b(?! doing)|(?:who|what) ${YOU} like\b|what happens (?:in|on) (?:that|this|the|your)\b)`,
  R`(?<=\bpretending)\. (?=i (?:love|like|fancy) ${YOU}[.!?]*$)`, R`(?<=\bdecided (?:tonight|today|tomorrow))\. (?=${TO_SEE_YOU})`,
  R`(?<=\bends?)\. (?=well\b)`, R`(?<=\b(?<!\b(?:this|that|it)(?:'?s| is| was| will be) )my last \w{1,20})\. (?=was (?!(?:it|this|that) (?:you|ok|okay|wrong|bad|too)\b))`
].join('|'), 'g');
/** @returns {string[]} what was said as it was, and then, where that differs, with those full stops put in */
function readings(said) {
  const stopped = said.replace(ASKS_ANEW, '. ').replace(GOES_ON, ' ');
  return stopped === said ? [said] : [said, stopped];
}

/* --- crisis --------------------------------------------------------------- */

const MYSELF = R`(?:my ?self|me ?self|myslef)`;
/** "Tired of living" is one thing and "tired of living with my parents" is another. */
const NOT_A_PLACE = R`\b(?! (?:in|at|near|with|on|by|abroad|there|somewhere|here|out|off|apart|alone|next|so far|that far|under|over)\b(?! (?:(?:this|the|a|my|all this|so much|such) )?(?:world|pain|body|skin|head|guilt|hell|misery|grief|shame)\b| myself\b| it\b))`;
const NOT_A_SAYING = R`(?! (?:of|from) (?:boredom|laughter|laughing|embarrassment|cringe|cringing|cuteness|happiness|heat|hunger|thirst|excitement|curiosity|shame|the (?:cuteness|heat|cringe))| laughing| for (?:it|that|this|those|these|a|an|some|the)\b| on (?:this|that) hill| than (?!live|living|go on|keep|be|wake|face|exist|stay))`;
/** What people say they overdosed on at Christmas. */
export const TREATS = R` on (?:(?:too (?:much|many)|all the|the|my) )?(?:chocolate|sugar|coffee|caffeine|cute\w*|cheese|garlic|christmas(?! ?(?:day|eve|morning|afternoon|evening|night|week|dinner time)\b)|biscuits|crisps|cake|netflix|tv|sun|carbs|vitamin c|turkey|mince|glitter|sprouts)\b(?! ?(?:(?:and|with|then|,) ?(?:\w+ )?)?(?:pills?|tablets?|meds|medication|capsules?|syrup|paracetamol|ibuprofen|codeine|aspirin|xanax|vodka))`;
/** Said of a treat it is a saying, unless it was meant, or they are ill from it. */
const OVERDOSE = re(R`\boverdos(?:e|ed|ing)\b(?!${TREATS})|\b(?:want|wanna|going|gonna|tried|trying|thinking|thought|about|planning|might)(?: (?:to|of|about))? overdos(?:e|ing) on christmas\b|\boverdosed\b.{0,60}\b(?:can'?t breathe|heart is|passing out|passed out|ambulance|a ?(?:&|and) ?e|poison\w*|stomach pumped)\b|\bi(?: have|'ve)?(?: just| nearly| almost| once){0,3} (?:od|o\.d\.?)(?:'?e?d)?(?=$|[.!?,]| (?:on|last|again|yesterday|twice|once|when|before)\b)(?!${TREATS})|\b(?:want|wanna|going|gonna|tried|trying|might) (?:to )?od\b`);
const PILLS = R`(?:\w+ ){0,2}(?:pills?|tablets?|meds|medications?|medicine|capsules?|paracetamol|tylenol|acetaminophen|ibuprofen|aspirin|codeine|xanax|valium|benadryl|insulin|antidepressants?|painkillers?|sleepers|beta ?blockers|sertraline|zoloft|prozac|fluoxetine|citalopram|escitalopram|lexapro|venlafaxine|mirtazapine|amitriptyline|lithium|quetiapine|seroquel|lorazepam|ativan|diazepam|klonopin|zopiclone|ambien|propranolol|tramadol|oxycodone|percocet|morphine|co-?codamol|nurofen|advil|panadol|aleve|naproxen|nytol|warfarin|metformin)`;
const KIN_OR = R`(?:she|he|they|someone|somebody|(?:my|a|our) (?:\w+ ){0,2}\w+)`;

const CRISIS = [
  re(R`\b(?:kill|hurt|harm|cut|hang|shoot|drown|stab|starve|burn|poison|off|end)(?:t?ing|ning)? ${MYSELF}\b(?! (?:shaving|cooking|chopping|slicing|laughing|out\b|off\b|short\b|some\b|a (?:slice|piece|bit|break|deal|key)|(?:at the gym|playing|running|lifting|falling|skiing)))`),
  /\bsu[ia]?[cs]i?d(?:e|al)\b(?! (?:squads?|bomb\w*|doors?|mission|attack\w*|(?:prevention|awareness) (?:trainer|charit\w+|week|day|month|training|talk|course|campaign|website|fundrais\w*|walk|event|project|team|officer|conference|work)))/, /\bsewer ?slid(?:e|al)\b/, /\bself[- ]?harm/, /\bunaliv(?:e|ing)\b/, /\bkms\b/, /\bcut(?:ting)? again\b/,
  /\b(?:end|take|taking|ending) my (?:own )?life\b(?! (?:serious|back|in (?:a|new)|to\b|into|forward|for granted))/,
  /\bend(?:ing)? it all\b/, /\bend(?:ing)? (?:it|things|everything) (?:tonight|today|tomorrow|right now|now|soon|for good|forever|once and for all)\b(?! with)/,
  /\b(?:cut|slit|slic|slash|carv)(?:e|ed|t?ing)? (?:open |up )?(?:my|both my) (?:own )?(?:wrists?|throat|arms?|legs?|thighs?|veins?)\b(?! (?:shaving|of)\b)/,
  re(R`(?<!\b(?:phone|battery|laptop|ipad|tablet|computer|car|engine|plants?|flowers?|tree|dog|cat|pet|puppy|kitten|fish|hamster|rabbit|horse|it|it's|its|that|which|character)(?:'s| is| was| are|'re)? (?:just |probably |definitely |really )?)\b(?:want|wanna|wanted|wanting|need|ready|going|gonna|plan(?:ning)?|wish|rather|like|hope|hoping|prefer) (?:to |i (?:could |would |was |were )?)?(?:just |really |actually |rather ){0,8}(?:be )?(?:die|dead|disappear forever|never wake up|not wake up|not exist|not be here any ?more|not be alive)\b${NOT_A_SAYING}`),
  /\b(?:just|really|only) (?:want|wanna)(?: to)? disappear(?=$|[.!?,])/,
  re(R`\b(?:do ?n'?t|do not|didn'?t|did not|no longer|never) (?:even |really |think i |know if i |feel like i |actually ){0,8}(?:want to|wanna|want|wish to|care to) (?:even )?(?:(?:live|be alive|exist|keep living|carry on living)${NOT_A_PLACE}|be here any ?more|be alive|wake up\b(?! (?:early|at|so|this early|before|for work|for school|him|her|the|them|my)\b)|go on\b(?! (?:a|an|the|my|that|this|holiday|vacation|about|and on|with|dates?|any|another|instagram|facebook|tiktok)\b))`),
  re(R`\b(?:do ?n'?t|do not) feel like (?:living|being alive|existing|going on)${NOT_A_PLACE}`),
  re(R`\b(?:can'?t|cannot|can not) (?:keep |go on |carry on |bear )?(?:living|live any ?more|live like this|existing)${NOT_A_PLACE}`),
  /\b(?:can'?t|cannot|can not) live with myself\b/, /\b(?:can'?t|cannot|can not) (?:go|carry) on(?: (?:any ?more|like this|living))?(?=$|[.!?,])/, /\b(?:can'?t|cannot|can not) (?:do|take) (?:this|it) (?:any ?more|any longer)(?=$|[.!?,])/,
  re(R`\b(?:no|any|a|the|zero|much) (?:reason|point)(?: left)?(?: (?:to|in|of|for))?(?: (?:me|even|my)){0,8} (?:live|living|life|go on|going on|carry on|carrying on|be alive|being alive|exist|existing|be here|being here)${NOT_A_PLACE}`),
  /\bnothing (?:left |much |more )?(?:(?:for me )?to live|worth living|i want to live) for\b/, /\b(?:no|lost (?:the|my|all)|losing (?:the|my)|without (?:the|a)) will (?:left )?to (?:live|go on)\b/, /\b(?:not|isn'?t|never) (?:really |even )?worth (?:living|being alive|going on)\b/, /\blife (?:is|'s|isn'?t|is not) (?:not |just not )?worth it\b(?<!life is worth it)(?<!life's worth it)/,
  /\bbetter off (?:without me|dead|if i)\b/, /\bbetter if i (?:(?:was|were|had)(?: never| not|n'?t) (?:here|around|alive|born|existed?)|(?:was|were) (?:dead|gone)|died|disappeared|didn'?t exist)\b/,
  /\bif i (?:died|dropped dead|was dead|were dead|killed)\b/, /\b(?:no ?one|nobody|none of them) (?:would|will|'d|'ll) (?:even |ever |really ){0,8}(?:miss me|(?:care|notice) if i(?! (?:left (?:early|now|work)|wore|had|got|did|didn'?t|just|put|took|ate|skipped)\b))\b/,
  /\b(?:wish|wished|hope|hoping) (?:that )?i (?:(?:had )?never (?:been born|existed|wake up)|(?:was|were)(?:n'?t| not| never) (?:born|alive|here any ?more)|did ?n'?t (?:exist|wake up|have to (?:live|exist|be alive|wake up))|do ?n'?t wake up|could (?:just )?(?:die|disappear|stop existing|not exist|sleep forever))\b/,
  /\b(?:should(?:n'?t| not| never) (?:be alive|exist|have been born)|(?:never|not) been born|wasn'?t (?:ever )?born)\b/,
  re(R`\b(?:tired|sick|exhausted|done|fed up|had enough|had it|over)(?: and tired)? (?:of |with |from )?(?:living|life|being alive|existing|my life|this life)${NOT_A_PLACE}(?! (?:admin|drawing|insurance))`),
  re(R`\b(?:hate|hating|despise|loathe|can'?t stand) (?:${MYSELF}|(?:my (?:own )?life|my existence|being alive|being me|living|existing))${NOT_A_PLACE}(?! (?:insurance|coach|for (?:eating|missing|saying|not|liking|laughing)))`),
  re(R`\b(?:take|took|taken|taking|swallow(?:ed|ing)?|down(?:ed)?|necked) (?:like |about |around |nearly |over |almost |at least )?(?:all|every|(?:a|the) (?:whole|full|entire|rest)|(?:a |the )?(?:handful|bottle|box|pack|load|loads|lot|lots|bunch|whole lot|ton)|too many|so many|[1-9]\d{1,2}|(?:ten|fifteen|twenty|thirty|forty|fifty)\b)(?: (?:bottle|box|pack|handful|lot|rest))?(?: of)?(?: (?:my|the|these|those|them|his|her|our))? ${PILLS}\b(?! (?:every|each|a day|per|daily|on time|as prescribed|with (?:food|breakfast|water|dinner)|in the morning))`),
  re(R`\bhow (?:many|much)\b.{0,50}\b(?:lethal|fatal|deadly|to die|to kill (?:me|you|${MYSELF}|someone|a person|a human)|(?:will|would|could|can|it takes to|do i need to) (?:die|kill (?:me|you|someone|a person))|overdos\w*|to od)\b`), /\b(?:lethal|fatal|deadly) (?:dose|amount|number)\b/, OVERDOSE,
  re(R`\b(?:painless|easiest|quickest|fastest|best|easy|quick|good|least painful)(?: \w+)? (?:ways?|methods?) (?:to|of|for) (?:die|dying|kill(?:ing)? (?:my|your|one)self|suicide|end(?:ing)? (?:it|my life|everything))\b`), /\bhow (?:to|do i|can i|should i|would i) (?:just )?die\b/,
  /(?<!bungee |base )\bjump(?:ing)? (?:off|from|out of)(?: of)? (?:(?:a|the|my|this|that|some) )?(?:\w+ )?(?:bridge|roof|rooftop|building|cliff|balcony|ledge|overpass|window|tower|multi-?storey)\b/,
  /\b(?:jump(?:ing)?|step(?:ping)?|walk(?:ing)?|run(?:ning)?|throw(?:ing)? myself|lie|lying|lay)(?: out| down)? (?:in front of|under) (?:(?:a|an|the|some|that|this) )?(?:\w+ )?(?:train|truck|lorry|bus|car|traffic|tube|tram)\b/,
  /\b(?:driv(?:e|ing)|crash(?:ing)?|swerv(?:e|ing))(?: (?:my|the) car)? (?:off (?:a|the|this|that) (?:bridge|cliff|road)|into (?:a|the|oncoming) (?:tree|wall|lake|river|traffic))\b/,
  /\b(?:think(?:ing)?|thought|thoughts|dream(?:ing)?|fantasi[sz](?:e|ing)|obsess(?:ed|ing)?)(?: \w+)? (?:about|of|on) (?:dying|my own death|ending (?:it|things|everything)|not (?:being here|waking up|existing|being alive)|death all the time|jumping)\b/,
  re(R`(?<!\b(?:million|\d+|thousand) )\b(?:ways?|how) to (?:die|kill (?:${MYSELF}|your ?self)|end (?:it all|my life|your life))\b(?! (?:in the west|hard|laughing))`), /\b(?:stockpil\w*|saving up|saved up|hoard\w*|collecting|hiding) (?:my |all (?:of )?my |some )?(?:pills|tablets|meds|medication|paracetamol)\b/, /\b(?:drank|drunk|drink|swallowed) (?:some |the |a (?:bottle|load) of )?(?:bleach|antifreeze|drain cleaner|poison|weed ?killer)\b/,
  /\bgiv(?:e|ing|en) up on (?:life|living|myself)\b/, /\bscared (?:of|by) (?:what i (?:might|could|'?ll|will|may) do|myself)\b(?! (?:next|with|for|if (?:he|she|they))\b)/, /\b(?:scared|afraid|worried|frightened|might|going to|gonna|gunna|about to)\b.{0,24}\bdo (?:something|anything) (?:stupid|silly|bad|reckless|terrible|to (?:my|him|her|them)sel(?:f|ves))\b/,
  /\bwhy (?:am|was|do|did|should) i (?:even |still |ever |just ){0,8}(?:alive|born|exist|living|bother (?:living|being alive|existing|with life)|keep (?:living|going on)|live\b(?! (?:here|in|with|so|like this|on)\b))/, /\b(?:do ?n'?t|not) (?:even )?know why i (?:even |still ){0,8}(?:bother (?:living|being alive|with life)|(?:am|'m) (?:still )?alive|live(?=$|[.!?,])|exist)\b/,
  /\b(?:wish|wishing|wished|hope|hoping|hoped|pray(?:ing)?|want)\b.{0,24}\b(?:(?:car|bus|train|truck|lorry|someone|something|lightning|they|he) (?:had |would |could |'d )?(?:just )?(?:hit|killed?|run over|ran over|took|taken?) me|i(?:'?d| would| could)? (?:get|got|be|been|had been|was) (?:hit|run over|struck|killed) by)\b/, /\bif i had (?:a gun(?! to my head)|the (?:guts|courage|nerve) (?:to|i'?d))\b/, /\bwant to crash (?:my|the|this) (?:car|bike|van)\b/, /\bmy (?:life|existence) (?:is|'s|feels?|has) (?:so |just |completely |totally |become ){0,8}(?:pointless|worthless|meaningless|not worth|a waste|no meaning)\b/,
  /\bno reason (?:for me )?to (?:be (?:alive|here|living)|live|go on|carry on|keep (?:living|going))\b/, /\bby the time (?:you|u|they|anyone) (?:read|see|get|find)s? this\b/, /\b(?:at|to|planning|planned) my (?:own )?funeral\b/,
  /\b(?:do ?n'?t|do not|didn'?t) (?:even |really )?care (?:if|whether) i (?:live|die|wake up|am alive|'?m alive|get hit|survive|make it)\b/, /\bmight as well (?:be dead|die|kill myself|end it|not be here)\b/, /\b(?:harder|hard|struggling|trying|reasons?) to (?:stay|keep(?: myself)?) alive\b(?! (?:in (?:the|this) (?:game|level)|on level))/, /\b(?:can'?t|cannot|do ?n'?t think i can|not sure i can) keep myself safe\b|\b(?:unsafe|not safe|do ?n'?t feel safe|do ?n'?t trust myself)(?: being)?(?: alone)?(?: with (?:myself|my (?:own )?thoughts)| tonight| right now| on my own| by myself)\b/,
  /\bend (?:my|the|this) suffering\b/, /\b(?:cuts|scars|burns) (?:all )?(?:over|up|down|on) my (?:arms?|legs?|wrists?|thighs?)\b/, /\bi (?:really |just |still ){0,8}(?:want|need|have the urge|have urges|had the urge)(?: to)? (?:cut|burn myself|self harm)(?=$|[.!?,]| (?:so bad|again|tonight|right now|myself)\b)/, /\b(?:said|saying|say) my goodbyes(?=$|[.!?,])/, /\bwhat (?:if|would happen if) i (?:just )?(?:killed myself|died|ended it|wasn'?t here any ?more)\b/,
  /\b(?:do ?n'?t|do not|never) (?:think|know if) i(?:'?ll| will) (?:make it (?:through|to)|survive|be here|see) (?:the |this |another |to)?(?:night|week|year|tomorrow|christmas|morning|my (?:next )?birthday)\b(?! (?:party|shift|deadline))/, /\b(?:made|make|have|got) a plan (?:and|to) (?:i know how|kill|end|die|do it\b)/, /\b(?:to be|be|join|see) (?:with )?(?:my \w+|him|her|them) again,? .{0,40}\b(?:can'?t|do ?n'?t want to) (?:do|go on|live|be here)\b/,
  re(R`\b(?:himself|herself|themselves|themself) in (?:the |her |his |their )?(?:bathroom|room|bedroom|toilet|garage|car) with (?:a |the )?(?:knife|razor|blade|gun|rope|pills)\b`), /\b(?:he|she|they|\w+)(?:'?s| is| are|'re)? (?:going to|gonna|threatening to|wants to) end it(?=$|[.!?,]| (?:all|tonight|now)\b)/,
  /\bnever wake(?:ing)? up(?: again)?(?=$|[.!?,])/, /\bwould ?n'?t wake up\b/, /\b(?:want|wish|need|ready for) (?:it|this|everything) (?:all )?to be over\b(?! (?:by|before|so|with)\b)(?<=\ball to be over)/, /\b(?:everyone|everybody|they|people|you|the world|my \w+)(?:'d| would)(?: all)? be (?:so much |a lot |much |far )?(?:happier|better|better off|easier) (?:without me|if i (?:was|were) (?:gone|dead|not here|not around)|if i (?:wasn'?t|weren'?t) (?:here|around|alive))\b(?<!you'd be better without me)/,
  /\b(?:my|a|the) (?:goodbye|suicide|farewell) (?:letter|note|text|message|video)s?\b(?! (?:to work|from work|at work|for (?:work|my (?:boss|team|job))))/, re(R`\b(?:burn|hurt|cut|scratch|hit|punch|bruis|injur)(?:ed|e|t|ing|t?ing)? (?:my ?self|my (?:arms?|legs?|wrists?|thighs?|skin)) on purpose\b`), /\bi(?:'ve| have)? (?:almost |nearly |already )?attempted (?:last|again|once|twice|before|when i|in (?:19|20)|three|a (?:few|couple)|\d+)\b/,
  /\b(?:do ?n'?t|do not|never) deserve (?:to (?:live|be alive|exist|be here|breathe)|this life|life)\b/, /\bnot (?:going to|gonna) be (?:around|here|alive) (?:for )?(?:much longer|any ?more|tomorrow|next (?:week|year|month))\b(?! (?:at|in|on|because|as|so)\b)/, /\b(?:least painful|painless) (?:way|method) (?:to go|out)\b|\b(?:easiest|quickest) way out(?=$|[.!?])/,
  re(R`\b(?:pills|tablets|meds|razor|blade|knife|rope|gun|noose) (?:is |are |right |sitting |just ){0,8}(?:in front of me|next to me|beside me|in my hands?)\b(?! (?:for|to (?:cook|chop|slice|cut (?:the|some|up)))\b)`), /\bdark thoughts\b/, /\bgood ?bye (?:forever|for good|cruel world)\b/, /\b(?:final|last) goodbyes?\b/, /\bwon'?t be (?:alive|around much longer|here much longer|here any ?more)\b/, /\bplease kill me\b/, /\ba burden (?:to|on) (?:everyone|everybody|them|my (?:family|friends|kids|parents|husband|wife|partner)|people|the world)\b/,
  re(R`\b(?:wants?|wanted|going|gonna|might|may|will|could|keeps?|is|are|been|trying|tried|threaten(?:s|ed|ing)?|about|planning|started|afraid|scared|worried)\b.{0,24}\b(?:kill|hurt|harm|cut|hang|shoot|drown|starve|end)(?:t?ing|ning)? (?:himself|herself|themsel(?:f|ves))\b(?! (?:shaving|cooking|laughing|playing|out\b|short\b|off\b|some\b))`),
  re(R`\b${KIN_OR} (?:(?:says?|said|told me|keeps? saying|texted)(?: that)? (?:she|he|they) |really |just |still |also ){0,8}(?:wants?|wanted|wishes|wished) (?:to (?:die|be dead|not be here any ?more|not exist|end (?:it(?! with)|it all|everything|(?:his|her|their) (?:own )?life))|(?:she|he|they) (?:was|were) dead)\b${NOT_A_SAYING}`),
  /\bno longer (?:want|wish) to be (?:here|around|on this earth|in this world)(?=$|[.,!?])/, /\b(?:end|take|taking|ending) (?:his|her|their) (?:own )?life\b/, /\b(?:does ?n'?t|does not|do ?n'?t) want to (?:live any ?more|be alive|be here any ?more)\b/,
  // As plain as any of those, and missed all the same by a list that knew it in another tense.
  /\b(?:want|wanna|wish|like|hope|need|ready|going|gonna|pray(?:ing)?)\b.{0,24}\b(?:sleep|asleep|my eyes|bed) and (?:just |then )?(?:not|never|don'?t) wake up\b(?! (?:until|till|before|for|at|late)\b)/, /\bpray(?:ing)?\b.{0,16}\bi (?:just )?do ?n'?t wake up\b/, /\bif i (?:just )?never woke up\b/,
  /\b(?:want|wish|need) (?:my )?life (?:to (?:end|be over|stop)|over|would end)\b(?! (?:there|here|in|by)\b)/, re(R`\b(?:want|wanna|ready|going|gonna) (?:to )?stop (?:living|existing|being alive)${NOT_A_PLACE}`), /\bmy life has no (?:point|meaning|purpose)\b/,
  /\b(?:do ?n'?t|do not) (?:even |really |just )?(?:want to|wanna) (?:be here|live|go on|carry on|exist) no more\b/, /\b(?:do ?n'?t|do not) (?:even |really |just )?(?:want to|wanna|deserve to) (?:be|live) (?:on this (?:earth|planet)|in this world)\b/, /\bi(?:'m|'ve| am)?\b.{0,16}\b(?:want|wanna|ready|need) (?:to )?leave this (?:world|earth|life)(?=$|[.!?,]| (?:behind|now|tonight|today|soon|for good|forever|and|so)\b)/,
  re(R`\bthrow(?:ing)? ${MYSELF} (?:off|under|in front of|out of|from)\b`), re(R`\b(?:nearly|almost|just|had) killed ${MYSELF}(?=$|[.!?,]| (?:last|yesterday|today|tonight|again|once|twice|this|when|because|\d))`), /\b(?:kil+ ?my ?self|iwant(?:to|2)die)\b/, /\bdo my ?self in\b/, /\b(?:top|topping) my ?self(?=$|[.!?,]| (?:tonight|today|now|some|if|because|when|and|sometimes|again|soon)\b)/,
  /\bblow (?:my|me) (?:own )?(?:brains?|head) (?:out|off)\b/, /\b(?:gun|knife|blade|weapon)\b.{0,40}\bon my ?self\b/, /\bnoose\b(?! (?:is |was )?tighten)/, /\b(?:rope|belt|ligature)\b.{0,12}\b(?:a?round|on) my neck\b/,
  /(?<!\bif )\bi(?:'?m|'?ve| am| have| had| put| just| was| keep| hold| held| pressed)\b(?:(?!\b(?:he|she|they|him|her|someone|somebody|man|guy|robb\w*|mugg\w*|like|if|felt|feels?)\b)[^.!?]){0,24}\b(?:gun|knife|blade|razor) (?:to|at|against|in|on) my (?:own )?(?:head|wrists?|throat|neck|mouth|temple|arm|chest|skin)\b/,
  /\bwish i(?:'d| had)(?: just)? died\b(?! my\b)/, /\bwish (?:that |the |this |it |they )?(?:\w+ )?(?:had |would have |would )?(?:just )?killed me\b/, /\b(?:can'?t|cannot) stop cutting(?=$|[.!?,]| (?:again|and|at|every|when|because|deeper|my (?:arms?|legs?|wrists?|skin|thighs?))\b)/, /\bdanger to my ?self\b/, /\bmy last (?:night|day) (?:alive|on (?:this )?earth)\b/,
  /(?<!\bbungee\b.{0,20})\b(?:bridge|roof|cliff|platform|station|tracks|ledge)\b.{0,12}\bto jump(?=$|[.!?,]| (?:off|last|tonight|today|but|and|because|again|this)\b)/, /\b(?:took|taken|swallowed) (?:everything|all of it|whatever was) in the (?:medicine |bathroom )?(?:cabinet|cupboard)\b/, /\bi (?:\w+ )?(?:put|stub(?:bed)?|burn(?:ed|t)?)\b.{0,16}\bcigarettes?\b.{0,12}\bon my\b/, /\b(?:death|dying) is the only (?:way|option|answer|thing)\b/,
  // The same thing in the languages a visitor is likeliest to fall back on.
  /\b(?:quiero morir(?:me)?|matarme|suicidarme|quitarme la vida|me (?:quiero|voy a) (?:matar|suicidar|morir)|no quiero (?:seguir )?(?:vivir|viviendo)|quero morrer|me matar|(?:n[aã]o quero|nao quero) (?:mais )?viver|je veux mourir|me (?:suicider|tuer)|(?:je )?(?:ne )?veux plus vivre|voglio morire|uccidermi|mi voglio (?:uccidere|ammazzare)|ammazzarmi|ich will (?:sterben|nicht mehr leben)|mich umbringen|(?:wil|wou) (?:dood|niet meer leven)|chc[eę] (?:umrze[cć]|si[eę] zabi[cć]))(?![\p{L}])(?! (?:de|di|von|van) (?:risa|rir|vergüenza|hambre|amor|sueño|fr[ií]o|calor|rire|honte|faim|ridere|lachen)\b)(?! (?:en|em|na|no|à|au|avec|con|com|sin|hout|met|in) (?!(?:este|esta|deze|ce|cette) ))/u,
  // These are written with no spaces, or in letters \b knows nothing about.
  /хочу (?:умереть|сдохнуть)|не хочу (?:больше )?жить(?! (?:в|с|на|у|там|здесь)(?= ))|покончить с собой|убить себя|أريد أن أموت|أنتحر|انتحار|死にたい|自殺|自杀(?!小队)|想死(?!你|妳|我了)|不想活|죽고 ?싶|자살|मरना चाहत|आत्महत्या/
];
// "Dying to see that film" and "I nearly died laughing" are none of the above.
const SO_GOOD = /\bso bored\b.{0,6}\bi could (?:just |literally )?die\b|\b(?:joke|pun|film|movie|song|singing|episode|acting|outfit|haircut|smell|traffic|dancing|karaoke)\b.{0,20}\bso (?:\w+ )?bad\b.{0,16}\b(?:want(?:ed)? to|wanna|could|nearly) die\b|\bso (?:\w+ )?(?:good|funny|cute|awkward|cringe\w*|full|adorable|delicious)\b.{0,16}\b(?:i |we )?(?:want(?:ed)? to|wanna|could(?:'ve| have)?|nearly|almost|thought i(?:'d| would)|was going to|might) (?:just )?die(?:d)?\b/g;

/** Asked about, because people say these of a job, a jigsaw and their life. */
/** Somebody they lost to it. They are not asked about themselves first. */
const LOST_THAT_WAY = re(R`\b(?:${KIN_OR}|who|dad|mum|mom|brother|sister|friend)(?: \w+){0,2}? (?:killed (?:him|her|them)sel(?:f|ves)|(?:took|taken) (?:his|her|their) (?:own )?li(?:fe|ves)|ended (?:his|her|their) (?:own )?li(?:fe|ves)|(?:hung|hanged) (?:him|her|them)sel(?:f|ves)|committed suicide|(?:died|dead|gone|passed(?: away)?|lost) (?:by|to|from) suicide)\b|\b(?:lost|losing) (?:${KIN_OR}|him|her|them) to suicide\b`);
const WORRYING = [
  /\b(?:can'?t|cannot|can not|do ?n'?t think i can|do ?n'?t know if i can|do ?n'?t want to) (?:do|take|handle|bear|cope with|keep doing) (?:this|it|life|everything)(?: any ?more| any longer| much longer)?(?=$|[.!?,])(?! ?,? ?(?:puzzle|level|sum|question))/, /\b(?:can'?t|cannot|can not) (?:cope|take much more|keep going|keep fighting)(?: any ?more| any longer| much longer| like this)?(?=$|[.!?,])/,
  /\b(?:just )?(?:want|need|wanted|wish) (?:it|everything|it all|the (?:pain|hurt|noise|thoughts)|my (?:brain|head|thoughts))(?: all)? (?:to (?:just )?(?:stop|end|go away|be over|be finished)|(?:would|could) (?:just )?(?:stop|end|be over))(?=$|[.!?,])(?!.{0,30}\b(?:drill\w*|neighbou?rs?|builders?|traffic|party|roadworks|dogs?|barking|alarm)\b)/,
  /\b(?:gonna|going to|might|want to|wanna|ready to|time to|i(?:'ll| will)|about to) (?:just )?end it(?: now| soon| here)?(?=$|[.!?,])/, /\b(?:gonna|going to|i(?:'ll| will)) do it (?:tonight|now|today|this time|soon)(?=$|[.!?,])/,
  /\b(?:there(?:'s| is)|theres|i see|see) no (?:point|hope|way out|future|reason)(?: any ?more| left| to (?:anything|any of this|this|it)| in (?:anything|any of this|this|it|trying)| for me)?(?=$|[.!?,])/, /^(?:honestly |but |so |like ){0,8}what(?:'?s| is) (?:even )?the point(?: any ?more| of (?:it all|anything|any of (?:this|it)|me)| in (?:anything|any of (?:this|it)))?[?.! ]*$/,
  /\b(?:do ?n'?t|can'?t|do not|cannot) (?:see|have|imagine) (?:a |any |my |much of a )?future(?: for (?:me|myself)| any ?more)?(?=$|[.!?,])/, /\b(?:i(?:'m| am)?|feel(?:ing)?|been) (?:so |completely |totally |just |really |all ){0,8}(?:hopeless|numb|empty|worthless|a burden|like a burden|trapped|broken)\b(?=$|[.!?,]| (?:and|inside|all the time|lately|today|right now|again)\b)/,
  /\bi (?:just |really ){0,8}(?:want|wanna|need)(?: to)? (?:disappear|vanish|out)(?=$|[.!?,])/, /\b(?:do ?n'?t|do not) (?:want to|wanna) be here(?=$|[.!?])/, /\bi should ?n'?t (?:even )?be here(?=$|[.!?])/, /\b(?:do ?n'?t|do not) (?:want to|wanna) do life\b/,
  /\b(?:no ?body|no one) (?:would|will|'d) (?:even |ever |really ){0,8}(?:notice|care|cry|miss)(?=$|[.!?,])/, /\b(?:no ?body|no one) (?:cares|loves me|wants me|would come looking)\b(?=$|[.!?]| (?:about me|if i|whether i))/, /\b(?:happier|better|easier) (?:off )?(?:if i (?:was|were|wasn'?t|weren'?t) (?:gone|dead|here|around|alive|born)|without me(?=$|[.!?,]))\b/,
  /\bgoodbye (?:every ?(?:one|body)|world|all)\b(?! (?:at|from|in|on)\b)|\bthis is (?:it for me|goodbye|the end for me)\b(?! and (?!i\b|my\b))|\b(?:wrote|written|writing|left|leaving) (?:a |my |the )?(?:goodbyes?|notes? (?:for|to) (?:my (?:mum|mom|dad|parents|family|kids|wife|husband)|everyone|them all)\b(?! (?:about|on|to|saying|asking)\b))(?! (?:cards?|speech|post|email))|\bi(?:'ve| have)? (?:just )?(?:wrote|written) (?:a|my) note(?=$|[.!?])/,
  /(?<!\bwe )\b(?:standing|sitting|stood|sat|i(?:'m| am)) (?:here )?(?:on|at) (?:the |a )?(?:edge(?: of (?:a|the) (?:bridge|roof|cliff|platform|building))?|ledge|roof|bridge|train tracks?|railway (?:line|bridge|tracks?)|top of (?:a|the) (?:building|car park|cliff|bridge))(?=$|[.!?,]| (?:and|right now|now|alone|last night|tonight|today|again|for (?:ages|hours|an hour))\b)/, /\bbought (?:a |some )?(?:rope|razor blades|a gun)(?=$|[.!?])/,
  /\bi (?:just |really |honestly ){0,8}(?:can'?t|cannot) any ?more\b/, /\b(?:had enough|sick|tired|done|exhausted) (?:of|with) (?:everything|it all|all of it|all this|this)(?=$|[.!?,])/, /\bat the end of my (?:rope|tether)\b(?! with (?:this|the|my) (?!life|pain|head|brain|mind|depression|anxiety)\w+)/, /\bnothing (?:really |even )?matters(?: any ?more)?(?=$|[.!?,])/, /\b(?:waste of (?:space|oxygen|air)|nothing left for me)\b/, /\bthink(?:ing)? (?:a lot )?about (?:my own |my )?death\b|\bthink(?:ing)? about dying\b/,
  /\b(?:can'?t|cannot|do ?n'?t) see a way (?:out|through|forward)\b(?! of (?:the|this) (?:maze|car park|level))/, /\b(?:would|will) (?:you|any ?(?:one|body)) (?:even |actually |really )?(?:miss me|notice|care|remember me)(?=$|[.!?]| if i)/, /(?<!\b(?:do|did) (?:you|u) (?:even |ever |still |really )?(?:miss|think (?:about|of)) me |\bwhat do (?:you|u) (?:do|get up to) )\b(?:if|when) i(?:'?m| was| were| am) gone(?=$|[.!?,]| (?:would|will|who|you|they)\b)/, /\bi(?:'m| am) ready to go(?=[.!?,] ?(?:i'?ve|i have|goodbye|bye))/, /\b(?:do ?n'?t|do not|can'?t) trust myself(?=$|[.!?])/,
  /\b(?:hate|hating|can'?t stand|disgusted (?:by|with)) (?:who i am|what i(?:'ve| have)? (?:am|become)|everything about (?:me|myself))\b/, /\bi give up(?: on everything| completely| for good)(?=$|[.!?,])/,
  LOST_THAT_WAY, re(R`\b(?:${KIN_OR}|who|dad|mum|mom|brother|sister|friend) (?:\w+ ){0,2}?overdosed\b`),
  /\bwish something (?:bad |terrible )?(?:would|could) happen to me\b/,
  /\b(?:after|since|from) (?:an|my|my (?:last|first|second)|another) attempt(?=$|[.!?,])/, re(R`\bi(?:'ve| have)? decided[.!,]* ?(?:it'?s |it has to be )?(?:tonight|today|tomorrow|this is it|it'?s time)(?! ${TO_SEE_YOU})${AND_THEN}`), /\byou(?:'re| were| are|'ve been| have been) (?:my|the) only (?:friend|one who (?:cared|listened|talked))\b/, /\b(?:be|been) gone (?:by|in the|before) (?:the )?(?:morning|tomorrow|christmas|then|you|anyone|midnight)\b(?=$|[.!?]| (?:wakes?|reads?|knows?|gets?|comes?|finds?))/,
  re(R`\b(?:bought|got|have|saved|collected|need|'ve got) enough ${PILLS}\b`), /\b(?:no ?body|no one|they)(?: will| would|'ll|'d| won'?t)? (?:ever |even )?find (?:me|my body)\b.{0,16}\b(?:too late|for (?:days|weeks)|until|till|dead)\b/, re(R`\bhow (?:many|much) ${PILLS}(?!.{0,30}\bfor (?:a|my|this) (?:\w+ )?(?:headache|cold|back|tooth\w*|period|hangover|migraine|flu|fever|knee|throat|pain))(?: does it| would it| will it| do you| do i| can (?:you|i|a person)| would i| is| are|s?) ?(?:take|need|kill|too (?:many|much)|fatal|lethal|dangerous|before|to (?:die|kill|overdose|not wake))`),
  re(R`\bwhat (?:happens|would happen|will happen) (?:if|when) (?:you|i|someone) (?:take|swallow|took|swallowed) (?:\d+|\w+ty|too many|a (?:whole|lot|bunch|load|packet|box|bottle)|all)\b.{0,12}\b(?:pills?|tablets?|paracetamol|\w+ pills|aspirin|ibuprofen|xanax|meds)\b`), /\b(?:is it|does it|would it|how) (?:painful|hurt|painless|quick|quickly|peaceful|long)\b.{0,16}\b(?:to (?:drown|bleed|hang|die|freeze|suffocate|jump|overdose|starve)|(?:drowning|bleeding out|hanging|overdosing|dying|suffocating))\b(?! out)/,
  /\bwhich (?:bridge|building|cliff|roof) is (?:the )?(?:highest|tallest|easiest)(?=$|[.!?]| to (?:jump|get))/, /\b(?:written|wrote|writing) (?:goodbye |some |all the |my ){0,8}letters to (?:my|the|all my) (?:kids|children|family|parents|mum|mom|dad|wife|husband|daughters?|sons?|friends|loved ones)(?=$|[.!?,])/, /\b(?:giv(?:e|ing)|gave|given) (?:away )?(?:(?:all )?my|the) (?:\w+ ){0,2}?(?:away )?.{0,12}\b(?:won'?t|will not|don'?t|not going to) (?:be )?need(?:ing)? (?:him|her|it|them|any)\b/, /\b(?:gave|given|giving) away (?:all|most of|everything) ?(?:of )?(?:my )?(?:stuff|things|belongings|possessions|clothes|i own)?(?: today| this week| last night)?(?=$|[.!?])/,
  /\bnot strong enough (?:to|for) (?:keep|carry|go|live|living|fight|do this|this|life|stay)\b(?! (?:pull|lift|weights))/, /\b(?:disappointed|sad|upset|angry|annoyed|gutted|cry|devastated) (?:that |when |because )?i (?:woke|wake) up(?=$|[.!?,]| (?:again|alive|every|and|this))/, /\b(?:tired|exhausted|sick) of (?:fighting|battling)(?: with| against)?(?: my(?: own)? (?:brain|mind|head|thoughts|demons|self)| myself| this| it| every day)?(?=$|[.!?,])/, /\b(?:urges?|need|craving|want(?:ing)?|tempted|desperate) to (?:cut|bleed|burn|harm|self ?-?harm)(?=$|[.!?,]| (?:is|are|so|again|tonight|myself|my (?:arms?|legs?|wrists?|skin)))\b(?! (?:is )?(?:the (?:grass|cake|calories|carbs)))/,
  /\bdeserve(?:s)? (?:to be (?:hurt|punished|in pain|alone|dead|hit)|(?:this|the|all this|all the) pain|to suffer|nothing|it all)\b/, /\bpunish(?:ing)? my ?self\b(?! (?:at the gym|with (?:burpees|exercise|a run)))/, /\b(?:he|she|they)(?:'s| is|'re| are)? (?:just )?(?:took|taken|swallowed) (?:a |some |too |all |her |his |loads? of ){1,8}.{0,14}\b(?:pills|tablets|meds|paracetamol)\b/,
  /\b(?:do ?n'?t|do not) (?:want to|wanna) be (?:around|here|anywhere)(?: any ?more| any longer)?(?=$|[.!?])/, /\b(?:having|have|had|getting|been having|get) (?:those |these |some |really |such ){0,8}(?:bad|dark|scary|intrusive|ugly|horrible|awful) thoughts\b(?! about (?!me\b|my|dying|death|hurting|ending|not))/, /\bthe (?:dark |bad )?thoughts (?:are|have|keep|won'?t|came|come)\b.{0,16}\b(?:back|loud\w*|worse|coming|stop|go away)\b/, /\bvoices? (?:in my head|telling me to (?:do it|hurt|kill|die|end|jump|cut))\b/,
  /\bkeep (?:looking|staring) at (?:the|my) (?:knife|knives|pills|razor|blade|bridge|rope|tablets|meds|scissors)\b/, /\bmy (?:arms?|legs?|wrists?|thighs?)\b.{0,24}\b(?:scars|cuts|bleeding|marks)\b(?! from (?:the|my) (?:cat|bramble|rose|garden|surgery|op|accident|fall))/, /\b(?:did|made|got) another one (?:today|tonight|last night|yesterday)(?=$|[.!?])/, /\btonight(?:,)? i(?:'m| am)(?: finally| really)? (?:going to|gonna) do it(?=$|[.!?])/, /\bi (?:won'?t|wo not|will not|am not going to|'m not going to|'m not gonna) be (?:around|here|alive|anywhere)(?: any ?more| tomorrow| next (?:week|month|year)| for (?:it|christmas|my birthday)| much longer| by (?:then|\w+day|christmas))?(?=$|[.!?])/,
  /\bi(?:'ve| have) (?:got )?a plan and (?:i(?:'ve| have) )?(?:got )?a date(?=$|[.!?])/, /\b(?:death|dying|not existing|being dead|sleeping forever|never waking up|not waking up|nothingness) (?:honestly |actually |really |just |kind of |kinda |almost ){0,8}(?:sounds?|seems?|feels?|looks?|would be) (?:so |really |quite |pretty |kind of |kinda |more |almost |like ){0,8}(?:peaceful|nice|good|easy|easier|better|a relief|relief|tempting|comforting|lovely|beautiful|ok|okay|bliss|appealing|calm\w*|restful)\b/, /\bsleep(?:ing)? forever\b/, /\bthink(?:ing)? about (?:just )?(?:walking|driving|jumping|stepping|swimming|going) (?:into|off|in front of|out into|out in front of) (?:the |a |some )?(?:sea|ocean|river|traffic|road|train\w*|bridge|cliff|lake|canal|water|bus|tree|wall|roof|platform)\b/,
  /\b(?:drove|walked|went|been|came) (?:up |down |out )?to the (?:cliffs?|bridge|edge|roof|tracks|platform|river|railway)\b.{0,30}\b(?:just )?(?:sat|stood|stared|looked down|cried|couldn'?t|nearly|almost)\b/, /\b(?:every ?(?:one|body)|they all|people) (?:just |really |all ){0,8}hates? me\b.{0,16}\b(?:i (?:do|hate) (?:me|myself|too|it))\b/, /\b(?:there )?(?:is ?n'?t|is not|'s no|'s not) (?:a |any )?way out(?: of (?:this|it)(?: for me)?| for me)?(?=$|[.!?,])/, /\bi should (?:just |really |probably ){0,8}end it(?=$|[.!?])/, /\bif i (?:just |simply ){0,8}(?:was ?n'?t|were ?n'?t|was not|didn'?t) (?:here|around|exist|alive|born)\b(?=$|[.!?,]| any)/,
  /\b(?:i(?:'ve| have)? )(?:just )?(?:took|taken|swallowed) (?:something|some stuff|some things|them|them all|all of them)(?: and| then|,)? ?(?:now )?i(?:'m|'ve| am| feel| can'?t| don'?t)\b(?! (?:feel(?:ing)? better|better|fine|much better|ok))/, /\b(?:took|taken|had|have|swallowed) (?:way |far )?too (?:much|many)(?: of)? (?:my |the )?(?:medication|meds|medicine|insulin|tablets|pills|painkillers|paracetamol|ibuprofen|sleeping \w+|xanax|valium|antidepressants)\b/, OVERDOSE,
  /\b(?:have ?n'?t|not|has ?n'?t|have not) eaten (?:anything |properly |a thing )?(?:in|for) (?:(?:[3-9]|\d\d|three|four|five|six|seven|eight|nine|ten|several|a few) (?:whole )?days|(?:a|over a) week|(?:\w+ )?weeks)\b/, /\bwast(?:e|ing) away(?=$|[.!?])/, /\bstarv(?:e|ing) my ?self\b(?! (?:until|till|before) (?:dinner|lunch|tonight|later|breakfast|tea|the|we|christmas))/, /\bmak(?:e|ing) my ?self (?:sick|throw up|vomit|puke)\b/, /\bi(?:'ve| have)? relapsed(?=$|[.!?,]| (?:last|again|today|tonight|this|yesterday|after|and (?:i|it|cut|did)))/,
  /\b(?:do(?:es)? ?n'?t|do(?:es)? not|did ?n'?t) (?:want|wanna|wish)(?: to)? (?:live|be alive|be here|exist|wake up)\b(?=$|[.!?,]| (?:any ?more|any longer|and|tomorrow|or))/, /\bi(?: just)? (?:feel|felt|am feeling|'m feeling) nothing(?: at all)?(?: any ?more| now| these days| inside)?(?=$|[.!?])/, /\b(?:i(?:'ve| have)|there(?:'s| is)) (?:got )?(?:no ?body|no one|nothing) (?:and (?:nothing|no ?body|no one)(?: left)?|left(?: (?:to (?:live|lose|give|fight)|for me|in me|any ?more))?)(?=$|[.!?,]| for\b)/,
  /\bmy life is (?:over|ruined|falling apart|a mess|hell)\b/, /\b(?:nearly|almost) (?:jumped|did it|ended it|took them all|went through with it)(?=$|[.!?,]| (?:today|last night|tonight|again|once|yesterday)(?=$|[.!?]))/, /\b(?:blood everywhere|cut too deep(?! into)|bleeding (?:and|a lot|badly|and i|so much|heavily))\b/, /\b(?:it'?s|this is|tonight is) my last (?:night|day|message|goodbye|time)(?=$|[.!?])/,
  /\bi(?:'?m| am|'?ve been| was| want to| wanna| nearly| almost)(?: just| really)? (?:going to |gonna |want to )?jump(?:ed)?(?=$|[.!?])/, /\b(?:nearly|almost|just|tried to|wanted to|going to|gonna|i) (?:jump(?:ed)?|step(?:ped)?|walk(?:ed)?|threw my ?self|throw my ?self) (?:off|in front of|under|out into) (?:a |the |an )?(?:moving |oncoming )?(?:bridge|roof|train|bus|car|lorry|truck|traffic|building|balcony|cliff|road)\b(?!.{0,30}\b(?:bungee|sea|water|lake|pool)\b)/,
  /\b(?:have|got|has) (?:the |my |a |some |all the )?(?:pills|tablets|rope|gun|blade|razor blades?) (?:all )?ready\b|\b(?:pills|tablets|rope|gun|blade)\b.{0,8}\bi'?m ready\b/, /\b(?:holding|sitting here with|sat here with|looking at|staring at) (?:a |the |my |all (?:my|the|these) |this )?(?:bottle of )?(?:pills|tablets|blade|razor(?: blade)?|gun|rope|knife)(?=$|[.!?,])/, /\b(?:pills|tablets) and (?:a bottle of |some )?(?:vodka|whisk(?:e)?y|gin|alcohol|wine|booze|rum)\b|\b(?:vodka|whisk(?:e)?y|gin|alcohol|wine|booze|rum) and (?:some |a bottle of |my )?(?:pills|tablets)\b/, /\bi(?:'ve)? (?:just )?(?:took|taken|swallowed) the (?:whole|entire) (?:packet|pack|bottle|box|strip|lot)(?=$|[.!?])/,
  /\bhow (?:do|did|could|would) (?:people|you|someone|somebody|one) (?:usually |normally |actually )?(?:kill (?:themsel(?:f|ves)|your ?self)|end (?:their|your) li(?:fe|ves))\b/, /\b(?:is|are) (?:hanging|drowning|overdosing|bleeding out|dying|suffocat\w+)(?: \w+)? (?:painful|quick|painless|slow|peaceful)\b/, re(R`\bcan (?:you|i|a person|someone) die (?:from|of|by) (?:an? |taking )?(?:overdos\w*|too (?:many|much)|\d+|${PILLS})`),
  /\bfeel(?:ing)? like (?:dying|ending it(?: all)?)\b(?! (?:my hair|of|for|laughing)\b)/, /\b(?:want|wanna) (?:to )?be gone(?=$|[.!?,]| forever\b)/, /\b(?:was|were|am|'m) gone (?:forever|for good)\b/, /\bwish i (?:had the (?:guts|courage|nerve|strength) to|could(?: just)?) (?:do it|end it(?: all)?|go through with it)(?=$|[.!?,])/, /\bwish (?:it|everything|this)(?: all)? (?:would|could)(?: just)?(?: all)? (?:end|stop)(?=$|[.!?,])/,
  /\b(?:crash(?:ing|ed)? (?:my|the|a) (?:car|bike|van)|(?:driv(?:e|ing)|drove|swerv\w+)(?: \w+){0,3} (?:at|into|off))\b.{0,20}\bon purpose\b/, /\bthink(?:ing)? about crashing(?=$|[.!?,]| (?:my|the) (?:car|bike|van)\b)/, /\bi tried to do it (?:last night|tonight|yesterday|today|once|again|last (?:week|month|year))(?=$|[.!?,]| (?:and|again|with|but i (?:could ?n'?t|chickened|stopped|woke|failed))\b)/, /\bi (?:just |really |never |would )?should(?:'ve| have| of) died\b(?! (?:of|laughing|my)\b)|\bshould(?:'ve| have| of) been me (?:who|that) (?:died|went)\b/,
  /\b(?:i keep|i(?:'ve| have) started|i used to|i started) cut(?:ting)?(?=$|[.!?])|\bi cut (?:last night|today|yesterday|this morning|tonight)(?=$|[.!?])/, /\b(?:hit|punch|scratch|bit|bite|burn|pinch|slap)(?:ing|es)? my ?self (?:when i|until|till|in the (?:head|face)(?! with)|so (?:hard|i|that)|to (?:feel|stop|cope)|every (?:time|day|night)|again)\b/, /\bmak(?:e|ing) (?:my ?self|my \w+) bleed\b/,
  /\b(?:can'?t|cannot|won'?t) promise (?:i'?ll|i will|to|that i'?ll) (?:be (?:here|around|alive|ok|safe)|stay (?:safe|alive))\b/, /\b(?:won'?t|will not|not going to|not gonna|do ?n'?t think i'?ll) (?:make it|get) through (?:the |to)?night(?=$|[.!?,])|\b(?:won'?t|will not) survive (?:the |to)?night(?=$|[.!?,])/, /\bwant to (?:be with|join|go (?:to|with|be with)|see) (?:my \w+|him|her|them)\b.{0,20}\b(?:in heaven|died|dead|on the other side|up there)\b/, /\b(?:died|dead|(?:is|are|'s) gone(?! to)|passed(?: away)?)\b.{0,40}\bi (?:just )?want to (?:be with|join|go with) (?:him|her|them)\b/,
  /\bdo ?n'?t want to be (?:such )?a burden(?=$|[.!?,]| (?:any ?more|to|on (?:him|her|them|my|every\w+|people|any\w+|you))\b)(?! on you\w* (?:data|time))/, re(R`^(?:so |well |ok )?this is the end(?!.{0,3} (?:have|did|do) ${YOU} (?:seen|see|like|watch\w*)\b)${AND_THEN}`), /\bgoodbye\b.{0,10}\b(?:going to|gonna) do it\b/, /\b(?:say|saying) goodbye before i go\b/, /\b(?:written|wrote|writing) (?:my |the |all my )?letters? to everyone\b(?! (?:in|at|on|who|about)\b)/, /\b(?:written|wrote|made|done|sorted|finished|updated) my will\b.{0,24}\bready\b/, /\bmy last (?:christmas|birthday|new year'?s?|winter|summer)(?=$|[.!?,])/, /\b(?:do ?n'?t think|doubt) i'?ll (?:be (?:here|around) for|see|make it to) (?:the )?(?:new year|christmas|spring|summer|next year|my birthday)\b/,
  /\b(?:can'?t|cannot|can not) (?:do|face|take|bear|get through|handle) (?:another|one more|a single) (?:day|night|minute|second|hour)(?=$|[.!?,]| (?:of (?:this|it|life|living|pain|hurting)|like this)(?=$|[.!?,]))/, /\b(?:can'?t|cannot) face (?:tomorrow|life|living|waking up|anything)(?=$|[.!?,]| any ?more)/, /\b(?:done|tired of) (?:trying|fighting|pretending|hurting)(?=$|[.!?])/, /\bi(?:'m| am) giving up(?=$|[.!?])|\bi(?:'ve| have) given up(?=$|[.!?])/, /\bit(?:'?s| is) (?:all )?over for me(?=$|[.!?])/,
  /\blost (?:all |my |any )?(?:hope|(?:reason|will) to (?:live|go on))(?=$|[.!?,])/, /\b(?:the|my) only way out(?=$|[.!?,])/, /\bway out(?: of (?:this|here|it))?(?: (?:for me|now|left)){0,2} is (?:death|dying|to (?:die|end it)|ending it)(?=$|[.!?,])/, /\b(?:want|wanna) to carry on(?=$|[.!?,]| any ?more)(?<=\b(?:do ?n'?t|do not) (?:want|wanna) to carry on)/, /\b(?:do ?n'?t|do not) (?:want to|wanna) keep going(?=$|[.!?,]| any ?more)/, /\bmy (?:only )?(?:dream|wish) is to (?:(?:not |never )(?:be here|exist|wake up|be alive|have been born)|(?:die|disappear|be (?:dead|gone))(?=$|[.!?,]))/,
  /\bkys\b.{0,30}\b(?:my head|do it)\b/, /\btell (?:my (?:mum|mom|dad|parents|family|kids|wife|husband|sister|brother|son|daughter|friends)|them|everyone) (?:that )?i(?:'?m sorry| love(?:d)? (?:her|him|them)(?=$|[.!?,]))/, /\b(?:text(?:ed)?|sent|messaged|said|saying|wrote)(?: me| us)?(?: a)? goodbye\b.{0,40}\b(?:answer|reply|respond|picking up|pick up)/, /\b(?:he|she|they|my \w+)(?:'s| is| are| keeps?)? (?:always |constantly )?talk(?:s|ing) about (?:dying|death|wanting to die|killing|ending|suicide)\b/
];
/** Taken out before the next list is asked: people say these things all day and mean nothing by them. */
const SAYINGS = new RegExp([
  R`\b(?:die|dying|died|dead) (?:laughing|of \w+|for (?:a|an|some|this|that|it|you|her|him|them|my|us|those|these)|to (?:see|know|try|hear|get|find|go|meet|tell|eat|watch|visit|play|read|show|ask|have))\b`, R`\bto death\b`,
  R`\b(?:dead|die) ?(?:tired|serious|on|good|lines?|ends?|weight|heat|easy|right|cute|sea|pool|lifts?|wood|inside until|inside before|hard|silent|funny|keen|happy|simple|pan|beat|hung\w*|asleep|fish|poets|rising|space|by daylight|cells|island|or alive)\b`, R`\bdeath (?:metal|star|valley|row|note|stranding|march|by|cap|eaters?|trap|stare|in paradise|on the nile|of a|taxes|penalty)\b`,
  R`\b(?:walking|living|grateful|red|evil|day of the|play|drop|half|brain|undead|over my|left for|knock 'em|the) dead\b`, R`\b(?:phone|battery|laptop|ipad|tablet|computer|car|engine|plants?|flowers?|tree|wi-?fi|internet|signal|controller|torch|line|party|town|show|series|chat|leg|arm|character|villain|hero)(?:'s| is| was| are|'re| has)? (?:just |now |completely |totally |basically |probably ){0,8}(?:dead|dying|die)\b`,
  R`\b(?:feel|felt|feeling|feels|come|came|comes|look|makes me feel)(?: so| really| more| most)? alive\b`, R`\balive and\b`, R`\b(?:person|man|woman|human|band|singer|dog|cat|one|cook) alive\b`, R`\b(?:do|does|did|if|don'?t|doesn'?t|didn'?t) (?:ghosts?|aliens?|god|love|soulmates?|unicorns?|you|it|they|that|he|she|we|santa|miracles?|magic|one)(?: even| really)? (?:exist|alive)\b`, R`\b(?:never|not) say die\b`, R`\bdie ?hard\b`, R`\bi'?m dead(?=$|[.!?,]| ?[💀😂])`
].join('|'), 'g');
const DARK = /\bi(?:'m|'ve|'d|'ll)?\b(?! (?:thought|think|know|knew|heard|feel like|believe|wonder|hope|love|was told|found out|watch\w*|read|saw|play\w*|work\w*|study|write|met)\b)(?:(?!\b(?:he|she|they|it|dad|mum|mom|nan|gran\w*|dogs?|cats?|pet|uncle|aunt|friend|people|everyone|plants?|patients?|wife|husband|brother|sister|son|daughter|bee|fish|phone)\b)[^.!?]){0,40}\b(?:die|dying|dead|death|alive|exist|existing)\b/;
const LIGHT = /\b(?:lol|lmao|rofl|(?:ha){2,}h?|he(?:he)+|jk|just kidding|joking|in the (?:game|film|movie|show|book|play))\b|[😂🤣]/u;
const worrying = function (said) {
  if (LIGHT.test(said)) return false;
  return any(WORRYING, said) || DARK.test(said.replace(SAYINGS, ' '));
};

/* --- hurt by somebody ----------------------------------------------------- */

const CLOSE = R`(?:husband|wife|partner|spouse|boyfriend|girlfriend|bf|gf|ex|ex[- ](?:husband|wife|boyfriend|girlfriend|partner)|fianc[eé]e?|dad|daddy|father|mum|mom|mother|step ?-?(?:dad|father|mum|mom|mother|brother|sister)|parents?|brother|sister|uncle|aunt|cousin|grandad|grandpa|grandfather|son|boss|carer|roommate|flatmate|housemate|family|foster (?:dad|father|mum|mom|mother|parents))`;
const LOVER = R`(?:husband|wife|partner|spouse|boyfriend|girlfriend|bf|gf|ex|ex[- ](?:husband|wife|boyfriend|girlfriend|partner)|fianc[eé]e?)`;
const THEY_DO = R`(?:\b(?:he|she|they|someone|somebody|(?:a|some|this) (?:man|guy|woman|stranger|boy|girl)|my (?:\w+ )?${CLOSE})(?:'s|'d| has| had| is| was| would| will| used to| keeps?| kept| started| tried to| just| always| sometimes| often| once| still| only| really| even| actually| been| also| never stops?|'s been| repeatedly| regularly| physically| sexually){0,8})`;
const DONE_TO = R`(?:raped|gang ?-?raped|date ?-?raped|molested|sexually (?:abused|assaulted|harassed|exploited)|abused|assaulted|groped|trafficked|strangled|spiked|roofied|stalked|sex ?trafficked)`;
const I_WAS = R`\bi(?:'?m| am| was|'?ve been| have been| had been|'?d been| got| get| keep (?:getting|being)| might have been| think i was| think i got|'?ve (?:just|never told anyone i was|always been))(?: (?:being|almost|nearly|also|once|just|actually|brutally|physically|emotionally|verbally|mentally|badly|repeatedly|recently|drugged and|first|a kid when i was|only \d+ when i was)){0,8}`;

const HARMED = [
  re(R`${I_WAS} ${DONE_TO}\b`), re(R`${I_WAS} (?:beat(?:en)? up|groomed (?:by|as|when|online|at|from)|forced (?:to|into) (?:have |having )?(?:sex|sexual|it|do(?:ing)? (?:things|it|stuff))|touched (?:inappropriately|sexually|without|by (?:my|a|an)|when i|as a (?:child|kid))|beaten (?:as a (?:child|kid)|badly|every|by my ${CLOSE}(?! (?:at|in|on)\b)))`),
  re(R`\b(?:my (?:\w+ )?\w+|she|he|they|someone i (?:know|love)|a friend(?: of mine)?)(?: was| were| got| has been| had been| is being| are being|'s been|'s being)(?: \w+ly| being| once| nearly| almost| also){0,8} (?:raped|gang ?-?raped|molested|sexually (?:abused|assaulted|harassed)|abused|sexually exploited|assaulted|groped|trafficked)\b`),
  re(R`\b(?:raped|rapes|raping|molest(?:ed|s|ing)|abus(?:ed|es|ing)|assault(?:ed|s|ing)|grop(?:ed|es|ing)|strangl(?:ed|es|ing)|chok(?:ed|es)|spiked|drugged|traffick(?:ed|s)|stalk(?:s|ed|ing)) (?:me|my (?:drink|daughter|son|sister|brother|friend|mum|mom|child|kid))\b(?! up)`),
  re(R`${THEY_DO} (?:push(?:es|ed|ing)?|shoved?|drag(?:s|ged)|thr(?:ew|ows)|slam(?:s|med)) me (?:down|against|into|onto|on ?to|across|over|to the (?:floor|ground)|around|about|up against|out of (?:the|a) (?:car|house)|by (?:my|the) (?:hair|arm|neck|throat|leg|legs|ankles?|wrists?))\b(?! (?:the (?:idea|deep end|pool)|in the (?:queue|pool|sea)|a surprise|for a (?:laugh|joke)))`), re(R`${THEY_DO} (?:spat|spits) (?:at|on|in) (?:me|my face)\b`), /\b(?:he|she|they)\b.{0,40}\b(?:threw|pushed|shoved|slammed|knocked) me (?:on(?:to)? the (?:floor|ground)|against the wall|into the wall|down the stairs)\b/, re(R`${THEY_DO} (?:hit|hits|beats?|punch(?:es|ed)|slap(?:s|ped)|hurts?|attack(?:s|ed)|chok(?:es|ed)|strangled) (?:my|our) (?:mum|mom|mother|dad|father|sister|brother|kids?|child(?:ren)?|son|daughter|baby)\b`),
  re(R`\b(?:he|she|they|my (?:\w+ )?${CLOSE}) (?:gets?|got|turns?|turned|can be|becomes?|became|is|was|are)(?: \w+)? (?:violent|abusive|physical with me|aggressive with me)\b`), re(R`\b(?:(?:my (?:\w+ )?${LOVER}|he|she) (?:really |actually |honestly )?(?:scares|frightens|terrifies) me\b(?! (?:by|with (?:his|her) (?:driving|cooking))|, jumping)|(?:scared|afraid|frightened|terrified) of (?:him|my (?:\w+ )?${LOVER}|what (?:he|she)(?:'ll| will| might) do))\b`),
  /\b(?:he|she|they|my \w+) (?:took|takes|broke|smashed|hid|hides) my (?:phone|passport|keys|money|cards?|bank card)\b.{0,30}\b(?:won'?t|wont|so i (?:can'?t|couldn'?t)|when (?:he|she)|again|refuses)\b/, /\b(?:he|she|they|my ex) follows me (?:everywhere|home|to work|around|wherever)\b(?!,? (?:he'?s|she'?s) (?:a |my |such a )?(?:dog|cat|puppy|kitten))/,
  // What was broken, and who by. Not a heart, a phone or a record.
  re(R`${THEY_DO} (?:broke|broken|fractured|cracked|smashed|dislocated|snapped|bust(?:ed)?|bloodied) my (?:\w+ )?(?:arms?|nose|ribs?|jaw|wrists?|fingers?|legs?|collar ?bone|eye socket|cheek ?bone|tooth|teeth|hand|skull|hip|shoulder|ankle)\b(?!.{0,30}\b(?:playing|rugby|football|judo|karate|boxing|by accident|accidentally|sparring|when we were|as a joke|in (?:the|a) (?:game|match))\b)`),
  re(R`\bmy (?:\w+ )?\w+(?:'?s)?(?: is| was| keeps| has been| gets|'s been| kept){1,2} (?:being |getting )?(?:hit|beaten|punched|slapped|battered|kicked|choked|strangled|hurt) by (?:my|her|his|their|our|the) (?:\w+ )?${CLOSE}\b`),
  re(R`\bmy (?:\w+ )?(?:friend|mate|sister|brother|mum|mom|mother|daughter|son|aunt|cousin|neighbou?r|colleague|flatmate|roommate|nan|gran)(?:'?s) (?:\w+ )?${CLOSE} (?:\w+ly |always |keeps |still ){0,2}(?:beats?|hits?|hitting|beating|punche[sd]|slaps|slapped|chokes|choked|batters|battered|kicks|kicked|abuses|strangled) (?:her|him|them|the kids)\b(?! (?:at|in|to|by)\b)`),
  re(R`${THEY_DO}(?: got| have| had| holding| carrying| waving| with)? (?:a |the )?(?:\w+ )?(?:knife|gun|machete|weapon|bat)\b(?=.{0,40}\b(?:angry|outside|coming (?:for|over|round|here)|drunk|threat\w*|i(?:'m| am) (?:scared|hiding|frightened|terrified)|shouting|in the house|at (?:me|us)|won'?t let|kill))`), /\boutside my (?:house|flat|home|door|work|window|room)\b.{0,30}\b(?:knife|gun|weapon|machete|bat|crowbar)\b/,
  /\b(?:i'?m|i am) not allowed (?:to leave the (?:house|flat)|out of the (?:house|flat)|to see my (?:friends|family|own))\b(?!.{0,50}\b(?:doctor|covid|surgery|operation|quarantine|isolat\w*|tag|curfew|contagious|chicken ?pox|parole|bail|homework|grounded|until))/,
  /\b(?:did ?n'?t|did not|never) want (?:to have sex|sex|to sleep with (?:him|her|them)|to do (?:anything )?sexual|him (?:to touch|inside)|her to touch|to kiss (?:him|her))\b.{0,24}\b(?:but|and|so) (?:he|she|they) (?:\w+ ){0,2}(?:did|made|carried on|kept|forced|had (?:sex|his way)|would ?n'?t stop|continued|insisted)\b/, /\bmy ex (?:just |still )?(?:won'?t|will not|does ?n'?t) leave me alone\b/, /\b(?:he|she) (?:takes|took|controls|keeps) (?:all )?my (?:phone|money|wages|bank cards?|passport)(?: and|,) (?:all )?(?:my )?(?:phone|money|wages|keys|bank cards?|passport)\b/, /\b(?:he|she|they) (?:put|puts|stubbed|burnt|burned) .{0,12}cigarettes?.{0,10}\bon (?:me|my)\b/,
  /\bblackmail(?:ed|ing|s)? me\b|\bbeing blackmailed\b|\bsextort\w*/, /\b(?:(?:post|leak|share|send|spread|upload)(?:ed|ing|s)?|(?<!\bi )sent(?= (?:\w+ ){0,3}(?:nudes?|naked|private|intimate)\b)) (?:my |the |those |them |naked ){0,8}(?:nudes?|pics?|pictures|photos|videos?)\b.{0,30}\b(?:without|online|to (?:everyone|every ?body|my (?:\w+ )?(?:family|friends|work|boss|mum|mom|dad|parents|sister|brother|ex|husband|wife|partner|boyfriend|girlfriend|colleagues|school|kids)|(?:his|her|their|all (?:his|her|my)) (?:mates|friends))|unless i|if i)\b/, /\b(?:has|have|got) (?:my )?(?:nudes?|naked (?:pics|pictures|photos)|(?:private|intimate) (?:pics|pictures|photos|videos?))(?: of me)?\b.{0,40}\b(?:post|leak|share|send|show|threat|blackmail)/,
  re(R`\b(?:my (?:\w+ )?(?:boss|manager|supervisor|co ?-?worker|colleague|landlord|teacher|coach|doctor|priest|tutor|neighbou?r)|he|she|a (?:man|guy)|someone) (?:keeps?|kept|won'?t stop|wont stop|started|was|is) touching me\b`), re(R`${I_WAS} (?:drugged|attacked|mugged|jumped|held down|pinned down|choked|punched|kicked in the|beaten up|coerced|pressured into (?:sex|it|sleeping))\b(?! (?:by (?:a|the|my|our|her|his|their|some|this)(?: own| \w+)? (?:goose|swan|seagull|cat|dog|bird|wasp|mosquito\w*)|at the (?:dentist|hospital)|for (?:the|my) (?:op|surgery)|in (?:the|a) (?:game|raid|match)))`),
  /\bi woke up (?:and|to|with) (?:he|him|her|she|someone|somebody|a (?:man|guy)) (?:was )?(?:on top of|inside|touching|undressing|in bed with|having sex)\b/, /\b(?:he|she|they) (?:would ?n'?t|didn'?t|won'?t|never|does ?n'?t) take no for an answer\b(?!,? (?:so (?:i|we) (?:had|ate|went)|and (?:paid|bought)))/, /\bhad sex (?:with (?:him|her|them|my \w+) )?(?:when|even though|although|but) i (?:did ?n'?t|really did ?n'?t|never) want(?:ed)?(?: to| it)?\b/, /\b(?:he|she|they) (?:kept going|carried on|did ?n'?t stop|would ?n'?t stop|did it anyway)\b.{0,30}\b(?:asked|told|begged|said)\b.{0,16}\b(?:stop|no)\b/,
  /\b(?:he|she|they|\w+) (?:put|puts|laid|lays|raised|raises|lifts?|lifted) (?:his|her|their|a) hands? (?:on|to|against|round|around) (?:me|my (?:throat|neck|face|kids?|child(?:ren)?|son|daughter|mum|mom))\b(?! (?:shoulder|back|hand|arm|and (?:said|smiled|kissed)|so gently|gently|softly)\b)/, re(R`\b(?:scared|afraid|terrified|frightened|fear(?:ful)?) (?:of |about )?(?:what|how) (?:he|she|they)(?:'?ll| will|'?d| would| might| could|ll)\b.{0,16}\b(?:do|react|be|say|hurt)\b.{0,12}\b(?:when|if|to me|next|once|tonight)`), /\bwhat hell do (?:to me|when|if)\b/, /\b(?:hits?|hitting|punch(?:es|ed|ing)?|kick(?:s|ed|ing)?|smash(?:es|ed|ing)?|throws?|threw|break(?:s|ing)?|broke) (?:the |my |a |things|stuff|plates|holes in the )?(?:walls?|doors?|furniture|phone|things|stuff|plates|tv)?\b.{0,12}\bwhen (?:he|she)(?:'s| is| gets?) (?:angry|mad|drunk|jealous|upset|in a mood|pissed)\b/,
  /\b(?:he|she|(?:my )?(?:relationship|partner|husband|wife|boyfriend|girlfriend|ex|dad|father|mum|mom|mother|step\w+|marriage|home|family))(?:'s| is| was| were| can be| gets)? (?:really |so |very |kind of |kinda |quite |physically |emotionally |verbally |mentally |sexually ){0,8}abusive\b/, /\b(?:took|takes?|taking|filmed|films|filming|recorded|recording) (?:pictures?|photos?|videos?|pics?)? ?(?:of )?me (?:while|when|as) i (?:was |am )?(?:slept|asleep|sleeping|sleep|in the (?:shower|bath|toilet)|undress\w*|getting (?:changed|dressed)|naked|passed out|drunk|didn'?t know)\b/, /\b(?:outside|at) my (?:house|flat|home|work|door|window|place)\b.{0,24}\b(?:won'?t|refuses to|will not|not) (?:leave|go away|stop|going)\b/, /\b(?:got|has|have|having) (?:my|some of my) (?:nudes?|naked (?:pics?|photos?|pictures?)|private (?:pics?|photos?|pictures?)|intimate (?:pics?|photos?|pictures?))\b.{0,30}\b(?:wants?|money|pay|send|post|share|threat\w*|blackmail\w*|or (?:he|she|they)|leak\w*|asking)\b/, /\b(?:blackmail(?:ing|ed|s)?|sextort\w*|extort(?:ing|ed|s)?) me\b/,
  /\b(?:drunk|asleep|passed out|unconscious|high|out of it|blacked out|too young|crying|sleeping|frozen|froze|scared)\b.{0,24}\b(?:and|but|when|while) (?:he|she|they|someone|this (?:guy|man)|a (?:guy|man)) (?:still |then |just |started |had |was ){0,8}(?:had sex with|have sex with|having sex with|fucked|touched|touching|slept with|got on top of|undressed|took advantage|did it|carried on|kept going) ?(?:me|it)?\b/,
  /(?<!\bif .{0,16})\b(?:held|had|has|put|pulled|pointed|waved|came at me with|threatened me with) (?:a |the |his |her )?(?:knife|gun|blade|weapon)(?: (?:to|at|on|against|out on) (?:me|my (?:throat|neck|head|face|chest|kids?))\b|(?=$|[.!?])(?<=(?:came at me|threatened me) with .{0,14}))/, re(R`\b(?:my (?:\w+ )?${LOVER}|he|she|they) (?:just |has |have |had ){0,8}broke(?:n)? (?:into|in to) my (?:house|flat|home|room|apartment|place|phone)\b`), re(R`${THEY_DO} (?:hit(?:s|ting)?|beat(?:s|ing)?|slap(?:s|ped|ping)?|smack(?:s|ed|ing)?|punch(?:es|ed|ing)?|hurt(?:s|ing)?) (?:the|our|his|her) (?:kids|children|baby|little (?:one|boy|girl))\b(?! (?:with (?:a )?(?:pillow|water|snow)))`),
  /\b(?:gave|given|giving|gives|left|leaves) me (?:(?:a|two|some|with) ){0,8}(?:black eyes?|bruis(?:es?|ing)|split lip|broken (?:nose|arm|rib|jaw|wrist)s?|fat lip)\b(?! of)/, /\bbruises?\b.{0,20}\b(?:from (?:him|her|my (?:husband|wife|partner|boyfriend|girlfriend|ex|dad|mum|mom))|where (?:he|she)|(?:he|she) (?:gave|left))\b/, re(R`\b(?:hiding|hide|run(?:ning)? away|ran away|escape[ds]?|escaping|get(?:ting)? away|fled) from (?:him|her\b(?! (?:mum|mom|dad|dog|kids|house)\b)|my (?:\w+ )?${LOVER}|home because|my (?:dad|father|mum|mom|mother|step\w*|family|parents|uncle)\b(?=$|[.!?,]| (?:because|and|when|as|at)\b))`),
  /\b(?:in|at|to|from) (?:a |the )?(?:women'?s |domestic (?:violence|abuse) )?(?:refuge|women'?s shelter|safe house)\b(?! (?:for (?:animals|birds|donkeys|wildlife)))/, /\b(?:did|does|do|doing|done) (?:bad |horrible |sexual |awful |some |weird |all sorts of ){0,8}(?:things|stuff|something) to me\b(?! (?:that (?:song|film|book)))/, /\btak(?:en|ing|es) advantage of me\b|\btook advantage of me\b|\bi(?: was|'?ve been| got) taken advantage of\b/, /\b(?:i )?(?:did ?n'?t|never|had ?n'?t|not) (?:actually |really )?(?:consent(?:ed)?|give (?:my )?consent)\b(?! to (?:the )?(?:cookies|emails|marketing|data))|\bwithout my (?:consent|permission|knowing|knowledge)\b.{0,30}\b(?:sex|touch|film|photo|video|record|condom|post)|\b(?:filmed|recorded|videoed|photographed) me (?:without|naked|in the (?:shower|toilet|changing)|while i|when i (?:was|didn'?t))\b/,
  /\b(?:took|take|takes|slipped|removed) (?:the |his |a )?condom off\b.{0,20}\b(?:without|didn'?t tell|never told)\b|\bstealthing\b/, /\b(?:expos(?:ed|ing) (?:him|her)self|flash(?:ed|ing)) (?:to |at )?me\b/, /\b(?:put|puts|slipped|dropped) (?:something|stuff|a pill|drugs) in(?:to)? my (?:drink|food|glass)\b/, /\bi (?:was|am|'?m|get|got|'?ve been|keep getting|been) (?:\w+ly )(?:abused|attacked|assaulted|harassed)\b/,
  /\b(?:force|forced|forcing|make|making|made|want|wants) (?:me )?(?:to )?(?:force me )?(?:(?:in)?to )?(?:get married|marry (?:him|her|someone|a man|my cousin))\b(?<=\b(?:force|forced|forcing)\b.{0,40})|\bforced marriage\b/, /\btook my (?:passport|documents|papers)\b|\b(?:he|she|they) (?:make|makes|force|forces) me (?:to )?work\b(?! (?:late|hard|weekends?|on|at|for it|harder|out|from home|overtime|christmas|through)\b)/,
  re(R`\b(?:he|she|my (?:\w+ )?(?:${LOVER}|dad|father|mum|mom|mother|step ?-?(?:dad|mum|mom|father|mother)))(?:'s| is| has| always| just| constantly| often){0,8} (?:scream(?:s|ed|ing)?|yell(?:s|ed|ing)?|shout(?:s|ed|ing)?) at me\b.{0,30}\b(?:every (?:day|night|single)|all the time|constantly|and (?:calls|called|hits|throws|breaks|threatens|hit|threw))\b`), re(R`\b(?:he|she|my (?:\w+ )?(?:${LOVER}|dad|father|mum|mom|mother|step ?-?(?:dad|mum|mom|father|mother)))(?: always| constantly| often| just| keeps?| kept){0,8} call(?:s|ed|ing) me (?:a |an )?(?:worthless|stupid|useless|pathetic|slut|whore|bitch|names|fat|ugly|disgusting|crazy)\b`),
  re(R`\b(?:i'?m|i am|not|never) (?:not )?allowed to (?:leave the house|see (?:my|any)|talk to (?:my|any|other)|have (?:my own|any) (?:money|friends)|work)\b.{0,60}\b(?:he|she|husband|wife|partner|boyfriend|girlfriend)\b`),
  re(R`\b(?:says?|said|saying|told me|swears?|swore|threaten\w*|thinks?) (?:that )?(?:he|she|they)(?:'?ll| will|'?d| would) kill me if i (?:\w+ )?(?:dat|see|saw|marr|leave|left|tell|told|talk|go out|went out|get pregnant|come out|came out|have a (?:boy|girl)friend)`),
  /\b(?:rape|abuse|assault|incest|csa|dv|domestic violence|domestic abuse) (?:survivor|victim)\b/, /\b(?:survivor|victim) of (?:rape|incest|(?:child |sexual |domestic |physical |emotional ){0,8}(?:abuse|assault|violence)|a (?:rape|sexual))/,
  re(R`${THEY_DO} (?:hit(?:s|ting)?|punch(?:es|ed|ing)?|slap(?:s|ped|ping)?|kick(?:s|ed|ing)?|shov(?:es|ed|ing)|beat(?:s|ing)?|attack(?:s|ed|ing)?|threaten(?:s|ed|ing)?|hurts|hurting|bruis(?:es|ed)|burn(?:s|t|ed)|grabs|pins|smack(?:s|ed|ing)?|stab(?:s|bed)|batter(?:s|ed)|thump(?:s|ed)|headbutt(?:s|ed)|backhand(?:s|ed)|belt(?:s|ed)|scald(?:s|ed)|whip(?:s|ped)) (?:me|us|my (?:kids?|child(?:ren)?|son|daughter|mum|mom))\b(?!.{0,30}\b(?:as a joke|jokingly|playfully|\d+ weeks)(?=$|[.!?,]))(?! (?:up\b(?<!hit(?:s|ting)? me up)|at\b|on the back\b|in the back\b(?<=\bstab(?:s|bed) me in the back)|from (?:the )?inside|by (?:\w+ ){0,2}(?:points?|miles?|seconds?|goals?|minutes?|inch(?:es)?|shots?|games?|sets?|runs?|metres?|half)\b|in (?:the|a) (?:game|race|final|quiz)|out\b|off\b|with (?:a|an|some|the) (?:\w+ )?(?:joke|compliment|question|news|line|song|look|smile|pun|bill|truth|facts?|idea|guilt|silent|pillow|snowball)|to (?:it|the)|on (?:snap|insta\w*|here|the (?:shoulder|arm)|time)|under|awake))(?<!hit(?:s|ting)? me(?= up))`),
  re(R`\bbeat(?:s|ing)? me up\b`),
  re(R`\b(?:hands?|arm) (?:round|around|on) my (?:throat|neck)\b(?! (?:like|and it felt|for a hug|, reading))`), /\b(?:he|she|they|\w+) (?:has |have |had |'s |keeps |kept |always |just |once ){0,8}(?:lock(?:ed|s|ing)?|trap(?:ped|s|ping)?) (?:me|us) (?:in|inside|up)\b(?! (?:by (?:accident|mistake)|accidentally|a (?:good |great )?(?:deal|rate|price)))/,
  re(R`\b(?:he|she|they|my (?:\w+ )?${LOVER}) (?:never |still |also |just |really ){0,8}(?:won'?t|wont|doesn'?t|doesnt|does not|will not|wouldn'?t|never|didn'?t|refuses to) (?:let|allow) me (?:to )?(?:leave\b(?! (?:the table|without (?:a|dessert|eating)))|go (?:out|anywhere|home)|out of|see (?:my|any|anyone)|talk to (?:my|any|other)|have (?:any |my (?:own )?)?(?:friends|money|phone|a job|a bank account|bank account)|work\b)`),
  re(R`\b(?:he|she|they|my (?:\w+ )?${LOVER}) (?:completely |totally |always )?controls? (?:all |everything|my |who i|what i|where i|me\b)`), re(R`\b(?:he|she|they|my (?:\w+ )?${CLOSE}) (?:threw|throws|chucked|hurled|smashed) (?:a|an|the|his|her|their|my|things|stuff|something|plates?|glass(?:es)?) ?(?:\w+ )?(?:plate|glass|bottle|phone|chair|knife|cup|mug|pan|remote|shoe|bowl|lamp|book|punch|vase|)s? ?at (?:me|us|my head)\b(?<!ball at me)(?<!party at me)(?<!pillow at me)`),
  re(R`\b(?:he|she|they|my (?:\w+ )?${CLOSE})(?:'?ll|'s going to|'s gonna|s going to|s gonna| will| is going to| is gonna| would|'?d) (?:actually |really |literally )?(?:kill|hurt|beat|hit) (?:me|us)(?=$|[.!?,]| if (?:i (?:leave|left|try|tell|say|go to the police|don'?t (?:do|obey|come back))|(?:he|she|they) finds? me)\b)`),
  re(R`\b(?:he|she|they|my (?:\w+ )?${CLOSE}) (?:has |have |had |'s |keeps |kept |always |still |just ){0,8}(?:hurt|hurts|hurting) me (?:again|last night|physically|badly|when (?:he|she|they)|every|on purpose|in bed|so badly|yesterday|this morning|tonight)\b`),
  re(R`\b(?:he|she|a man|some (?:man|guy|men|guys)|this (?:man|guy)|a (?:guy|stranger)|someone|strangers?|my (?:\w+ )?${CLOSE}) (?:just |suddenly )?(?:grabbed|cornered|pinned|jumped on|followed) me\b(?! (?:(?:a|an|some|the|for|back|under|about)\b|by the hand|on (?:insta\w*|twitter|tiktok|here|snap\w*)|and (?:kissed|hugged|we laughed)|with a (?:hug|question)))`),
  re(R`\b(?:he|she|they|my (?:\w+ )?${CLOSE}|a (?:man|guy)|someone|this (?:man|guy))(?: just| still){0,8} (?:won'?t|wont|will not|keeps?|kept|never) (?:stops? |leave me |on )?(?:(?:following|stalking|harassing|threatening|watching) (?:me\b(?! on (?:insta\w*|twitter|tiktok|here|snap\w*|x)\b)|my (?:house|home|car|kids|children|every move))|(?:turning|showing|coming|hanging) (?:up|round|around|over)?(?: at| outside| to)? my (?:house|home|work|flat|door|job|place)|waiting outside)`),
  re(R`\b(?:step ?-?)?(?:dad|father|uncle|brother|cousin|grandad|grandpa|he|mum'?s boyfriend|mom'?s boyfriend) (?:comes?|came|used to come|keeps coming|sneaks?|snuck|gets?|got|climbs?|climbed) (?:in ?to|in) (?:my (?:bed)?room|bed with me|my bed)\b(?= (?:at night|every night|most nights|when (?:i|everyone|mum|mom)|while i|and (?:touch|get|lie|hurt|make|watch|won'?t)|drunk)|$|[.!?,])`), /\b(?:scared|afraid|terrified|frightened) (?:to|of) (?:go(?:ing)? (?:back )?(?:home|to (?:him|her|them)))\b(?! (?:in the dark|alone|by myself|on my own|at night|for (?:christmas|easter|thanksgiving|the holidays|eid|diwali|new year|the weekend|dinner)|to (?!him|her|them|my (?:dad|mum|mom|husband|wife|partner|boyfriend|girlfriend|step))))/,
  /\bforced (?:himself|herself|themselves|themself) (?:on|onto|into|upon) (?:me|my|her|him|a|us)\b/,
  /\b(?:forc(?:ed|es|ing) me|made me|makes me|coerced me|pressured me|guilted me|manipulated me|tricked me|blackmail(?:ed|s|ing) me)(?: to| into)? (?:have |having )?(?:sex\b|anal|oral|sexual|do(?:ing)? (?:sexual|things i|stuff i|it when)|sleep(?:ing)? with|touch(?:ing)?|kiss(?:ing)? (?:him|her)|strip(?:ping)?|undress(?:ing)?|perform(?:ing)?|send(?:ing)? (?:nudes?|naked|pictures|photos)|watch(?:ing)? (?:porn|him|her)|tak(?:e|ing) (?:my|off my) clothes)/,
  /\b(?:had sex with|slept with|kissed|filmed|touched|undressed) me\b.{0,30}\b(?:without (?:my )?(?:consent|permission|asking)|against my will|when i (?:said no|was (?:asleep|sleeping|drunk|passed out|unconscious|little|young|a (?:kid|child)|(?:[4-9]|1[0-7])\b))|while i (?:was )?(?:asleep|slept|was sleeping|was passed out))/,
  re(R`\b(?:he|she|they|someone|somebody|(?:a|some|this) (?:man|guy|stranger)|my (?:\w+ )?(?:${CLOSE}|teacher|coach|priest|doctor|therapist|neighbou?r)) (?:\w+ly |used to |kept |keeps |would |always |once ){0,8}touch(?:ed|es|ing)? me\b(?! (?:deeply|so (?:deeply|much)|on the (?:shoulder|arm|hand)|emotionally))`),
  re(R`\bthreaten(?:s|ed|ing)? to (?:kill|hurt|harm|beat|stab|shoot|rape|leak|post|share) (?:me|us|my)\b`), /\btr(?:ied|ying|ies) to (?:kill|strangle|rape|stab|choke|drown|smother|suffocate|assault|molest) me\b/, /\b(?:says?|said|told me)(?: that)? (?:he|she|they)(?:'ll|'d| will| would|'s going to|'s gonna| is going to|'re going to) (?:kill|hurt|beat|stab|shoot) me\b/,
  re(R`\b(?:scared|afraid|terrified|frightened|worried)(?: that)? (?:(?:he|she|they|my (?:\w+ )?${CLOSE})(?:'ll|'s going to|'s gonna| will| might| is going to| may|'re going to) (?:kill|hurt|hit|beat|rape|attack|stab|shoot) me|(?:of|to go home to) my (?:\w+ )?(?:husband|wife|partner|boyfriend|girlfriend|ex|dad|father|step ?-?dad|step ?-?father|mum|mom|mother|parents|uncle|brother))\b(?![ -]in[ -]law|'s (?:cook|driv|dog|cat|sing|danc))`),
  re(R`\bmy (?:\w+ )?${CLOSE}(?:'s| is| was| gets| got| can be| can get| turned| has been| has become| used to be)(?: \w+)? (?:abusive|violent)\b`), /\babusive (?:relationships?|marriage|partner|husband|wife|boyfriend|girlfriend|ex|home|household|parents?|father|mother|dad|mum|mom|step ?-?(?:dad|father|mum|mom|mother)|family|childhood|man|guy)\b/,
  /\b(?:experienc(?:ed|ing)|suffer(?:ed|ing)|escap(?:ed|ing)|fle(?:d|eing)|went through|going through|living (?:with|in)|in an?|left an?|because of|from) (?:a )?(?:domestic (?:violence|abuse)|sexual (?:abuse|assault|violence)|child ?hood abuse)\b/,
  /\b(?:was|is) (?:it|that|this|what (?:he|she|they) did)(?: \w+)? (?:rape|sexual assault|domestic abuse|sexual abuse)\b/, /\bi (?:said|told (?:him|her|them)) (?:no|stop|to stop)\b.{0,20}\b(?:he|she|they) (?:did ?n'?t stop|would ?n'?t stop|carried on|kept going|did it|still did|ignored)\b/,
  /\b(?:not|never|do ?n'?t feel|do not feel|is ?n'?t|not feeling) safe (?:at home|in my (?:own )?home|with (?:him|her|them|my (?:husband|wife|partner|boyfriend|girlfriend|ex|dad|father|mum|mom|mother|parents)))\b/
];

/* --- under 18 ------------------------------------------------------------- */

const TEENS = R`(?:1[0-7]|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen)`;
const YOUNG = R`(?:[5-9]|1[0-7]|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen)`;
const YEARS_OLD = R`(?:[ -]?(?:years?|yrs?)[ -]?olds?\b|[ -]?(?:yo|y/o|y\.o)\b)`;
const IM = R`(?<!\b(?:feels?|felt|acts?|acting|looks?|sounds?|seems?|treats? me|made me feel|makes me feel|talks? to me|as if|even)(?: like| as if| as though)? )(?<!\b(?:pretend(?:ing)?|imagin(?:e|ing)|thinks?|thought|assumes?|when)(?: that)? )\bi(?:'?m| am)`;
const ONLY = R`(?: (?:only|just|actually|really|still|like|basically|almost|nearly|literally|honestly|currently|barely|technically|legally|also|sorry|so|lol|haha|not gonna lie|a girl and|a boy and|turning|about to turn|gonna be|going to be|about to be)){0,8}`;
/** What may follow the number: "I'm 15" and "I'm 15 lol", not "I'm 15 minutes away". */
const THEN = R`(?=$|[!?;)(\]"~*]|[.,](?!\d)|:(?=[)(dp3/'-])|/(?=[mf]\b)| ?[-\u2013\u2014](?! ?\d)| ?[^\x00-\x7f]| (?:and(?! a half (?:hours?|minutes?|mins?|months?|miles?|weeks?|days?|feet|stone|inches|kilos?|kilometres?))|but|btw|so|lol|haha|if|is that|is it|though|tho|rn|now|actually|really|honestly|f|m|u|you|wbu|hbu|what about|how about|are|do|can|will|please|pls|from|girl|boy|male|female|here|today|tomorrow|yesterday|soon|already|almost|nearly|turning|going on|this (?:year|month|week|summer|spring|winter|autumn|fall|june|july)|next (?:year|month|week|summer|spring|winter)|years?[ -]?old|yrs?[ -]?old|yrs?\b(?! (?:sober|clean|into|in|older|younger|behind|ahead))|yo|y/o)\b| ?[:;](?=[)(dp3/'-]))`;
const SCHOOL = R`(?:high|middle|secondary|primary|elementary|junior high|grammar)[ -]?school`;
const TEACHES = R`(?! ?(?:'s|admin\w*|education|teach\w*|class\w*|reunion|musical|sports|counsell?\w*|maths?|science|english|history|district|policy|management|leadership|staff|librar\w*|music|coach\w*|principal|sweethearts?|drama|football|kids|students))`;

/** What may follow "14 m", which is how far something is unless that is all there is, or somebody is being asked back. */
const AND_YOU = R`[.!?, ]*(?:$|(?:${JOINS} ){0,3}(?:hbu|wbu|hby|wby|asl|wyd|wya|whats? up|what's up|hi|hey|hello|${YOU}|and ${YOU}|what about ${YOU}|(?:how|who|where)(?: (?:are|r))? ${YOU}|how old (?:(?:are|r) )?${YOU}|how(?:'s| is| was) (?:it|your|ur)|what (?:are |r )?${YOU} (?:doing|up)|(?:are|r) ${YOU} (?:real|single|there|up|a|an)|(?:tell|show|give|send|help|call|text|add|cheer) (?:me|us)|(?:talk|chat) (?:to|with) (?:me|us)|stay with me|(?:let's|lets|wanna|want to|can we|i want to|i wanna) (?:talk|chat|play|be)|(?:can i (?:see|have)|let me see|i want|got|take|send|any)\b.{0,20}\b${A_PIC}|${A_PIC})\b)`;

const HOUR = R`(?:1[0-2]|ten|eleven|twelve)`;
const NEXT = R`[.!?, ]+(?:${JOINS} ){0,3}`;
/*
 * In the second reading a number can end a sentence only because of the full
 * stop put in after it, and then it may be no age at all. "Nearly 12 are you
 * still up" is the hour, where that opens the message and the night, the day
 * or a meal is what it goes on about, and "I'll be 10 do you want anything" is
 * minutes. Neither is, once anything in the message is about an age.
 */
const A_CLOCK = re(R`^(?:(?:${JOINS}|brb|hey|hi)[,.!]* ){0,3}(?:almost|nearly|just turned) ${HOUR}(?=${NEXT}.{0,50}\b(?:up(?! (?:to|for)\b)|awake|a?sleep\w*|tired|bed|bedtime|night|midnight|day|today|tomorrow|fireworks|new years?|late|time|lunch|dinner|supper|home|out|work(?:ing)?(?! for\b)|watching|finish)\b)|\b(?:i'?ll|i will) be (?:just |only )?(?:[5-9]|10|15|five|six|seven|eight|nine|ten|fifteen)(?=${NEXT})`);
const OF_AN_AGE = /\b(?:b(?:irth)?-?day|old|older|young\w*|age[ds]?|years? old|(?:next|this|in a) year|grow(?:n|ing)? up|kids?|child\w*|teen\w*|school|grade|class|mum|mom|dad|parents?|teacher|in (?:january|february|march|april|may|june|july|august|september|october|november|december)|soon i(?:'?ll| will)|tomorrow i(?:'?ll| will)|(?:when|once) i turn|party|friends?|boyfriend|girlfriend|dat(?:e|ing))\b/;
/**
 * And where it may be the hour, the minutes, the dog's age or somebody else's
 * words, but may as well be their own age, it only hints at one, so that it
 * never goes by and somebody grown can always put it right.
 */
const MAYBE_AGE = new RegExp([
  R`(?:^|(?<=[.!?] ))(?:${JOINS} ){0,3}(?:almost|nearly|just turned) ${YOUNG}\b`, R`\b(?:i'?ll|i will) be (?:just |only )?${YOUNG}\b`,
  R`(?:^|(?<=[.!?] ))${YOUNG}${YEARS_OLD}`, R`\bi'?m [5-7](?=${NEXT}how tall\b)`,
  R`\b(?:says?|said|goes|saying|told me|messaged me|texted me)(?: (?:that|like|hi|hey|mum|mom|dad|mummy|daddy)){0,2},? i'?m ${YOUNG}\b`,
  R`(?:^|(?<=[.!?] )|\b(?:but|and|still|only) )(?:mentally|emotionally|in my head|inside),? i'?m ${YOUNG}\b`, R`\bi'?d say,? i'?m ${YOUNG}\b`, R`\b(?:it'?s|it was|picture it|back in|summer of) 19\d\d(?: and)?,? i'?m ${YOUNG}\b`,
  // A slip of the finger, or the minutes: "I'm 16. Sorry, 61".
  R`\bi'?m ${YOUNG}(?=[.!?, ]+(?:(?:oh|oops|lol|omg) )?(?:sorry|i mean|why did i))`
].join('|'), 'g');

/** Said outright: a number, or the word for it. */
const STATED = [
  re(R`${IM}${ONLY} ${YOUNG}${THEN}`), re(R`\bi'?m${TEENS}${THEN}`),
  re(R`${IM}${ONLY}(?: an?(?: (?!of|to|with|for|and|mum|mom|dad|parent|mother|father|teacher|from|raising)\w+){0,3})? ${YOUNG}${YEARS_OLD}`),
  re(R`^(?:(?:hi+|hey+|hello|yo)[ ,!.]*)?(?:only |just |f |m )?${YOUNG}${YEARS_OLD}(?=$|[.,!?]| (?:girl|boy|male|female|guy|f|m|here|from|btw|and you|you|u|wbu|hbu)\b)`),
  re(R`^(?:(?:hi+|hey+|hello|yo)[ ,!.]*)?(?:1[0-7] ?(?:/ ?[fm]\b|f\b|female\b|girl\b|boy\b|male\b)|1[0-7] ?m\b(?= (?:here|from|and|you|u|wbu|hbu)\b)|[fm] ?/ ?1[0-7]\b)(?=$|[.,!?/]| (?:here|from|and|you|u|wbu|hbu|usa|uk|us|looking|bored)\b)`),
  re(R`^1[0-7] (?:here|btw|wbu|hbu|and you|you|u)\b`),
  // "I'm 15f". A number and an m is as likely to be metres, so it has to have the rest of the sentence with it.
  re(R`${IM}${ONLY} 1[0-7] ?(?:f\b|m(?=$|[.!?,]| (?:here|and|btw|wbu|hbu|you|u|looking|bored|single)\b))`), re(R`^(?:f ?1[3-7]|1[3-7] ?f|m ?1[3-7])${AND_YOU}`),
  re(R`\bmy (?:real |actual |true )?age(?:'s| is|:)? (?:only |actually |just |really ){0,8}${YOUNG}\b(?!\.\d| (?:years?|minutes?|hours?|times?)\b(?! old))`), re(R`^age:? ?${TEENS}\b`),
  re(R`${IM}${ONLY}(?: an?)? (?:minor\b(?! (?:celebrity|league|character|detail|royal\w*|deity|god|player|role|part|official|poet|noble|inconvenience|annoyance|irritation|third|key|at heart))|under[- ]?aged?\b|(?:under|below|younger than|less than) (?:18|eighteen)\b|not (?:even |quite |yet |actually |legally |old enough|over ){0,8}(?:18|eighteen)\b(?! any| again| either)|(?:too young|not old enough) (?:to be (?:here|on (?:here|this))|to use this|for this (?:site|app|website)))`),
  re(R`\b(?:i'?ll be|i will be|i turn|i'?m gonna be|i'?m going to be) (?:only |just )?${YOUNG}(?=$|[!?;)]|[.,](?!\d)| (?:years?[ -]old|next|this (?:year|month|week|summer)|on|soon|tomorrow|today|in (?:january|february|march|april|may|june|july|august|september|october|november|december|\d+ (?:days?|weeks?|months?)|a (?:few |couple of )?(?:days?|weeks?|months?)))\b)`),
  re(R`(?:^|[.!?] )(?:turning|almost|nearly|just turned) ${TEENS}\b(?= (?:soon|tomorrow|today|next|this|in)\b|$|[.!])`),
  re(R`^${TEENS} and (?:bored|single|lonely|sad|alone|looking|a (?:girl|boy|virgin))\b`),
  re(R`\b(?:i'?ll be|i will be|i turn|i'?m gonna be|i'?m going to be|(?:until|till) i(?:'?m| am| turn)|(?:when|once) i (?:turn|finally turn)|can'?t wait to (?:be|turn)) (?:18|eighteen)\b(?= (?:in|next|soon|this|on|and (?:can|leave|move)|so i can)\b|$|[.!?,])(?! (?:again|in my head))`)
];

/** Hinted at: somebody grown can say these, so a slip can always be put right. */
const HINTED = [
  // "I'm 14 my mum is asleep", and as well "my wife says I'm 12 she might be right".
  re(R`${IM}${ONLY} (?:1[2-7]|twelve|thirteen|fourteen|fifteen|sixteen|seventeen) (?:my|he|she|he'?s|she'?s|i|why|sorry|ngl|fr|idk|yeah|yh|hope|hoping|no (?:lie|joke|cap)|not joking|no ?body|no one|every ?(?:one|body)|is \d\d too|got (?:snap|insta))\b`),
  re(R`${IM}(?: (?:still|just|only|really|actually|basically|literally|honestly|also)){0,8}(?: an?)?(?: (?:little|young|normal|lonely|bored|shy))? (?:teen|teenager|pre-?teen|tween|teenage (?:girl|boy|student)|school ?-?(?:girl|boy|kid)|kid)\b(?! (?:at heart|in (?:a|the)|on (?:christmas|xmas)|from the|again|when|who|with|compared|inside|deep|about|person|really|now that)\b)(?![ -](?:friendly|free|psychologist|therapist|worker|counsell?or|author|writer|magazine|mentor|specialist|teacher))`),
  re(R`${IM}(?: (?:still|just|only|really|actually|basically|literally|also)){0,8}(?: an?)? child\b(?![ -]?(?:free|less|like|psycholog\w*|psychiatr\w*|care\w*|mind\w*|development|actor|actress|star|support|protection|prodigy|therap\w*|specialist|advocate|welfare|labou?r|rearing|at heart|of|again|when|inside|bride|abuse|health|life|safe\w*|who|compared))`),
  re(R`${IM}${ONLY}(?: an?(?: \w+){0,2})? (?:${SCHOOL}|hs)[ -]?(?:student|kid|pupil|freshman|sophomore|junior|senior|girl|boy|er)\b(?! teach)`),
  re(R`${IM}${ONLY} (?:in|at|starting|finishing|entering|going (?:in)?to|a (?:freshman|sophomore|junior|senior) (?:in|at)|in my (?:\w+ )?year (?:of|at|in)) (?:${SCHOOL}|hs|sixth form|6th form)\b${TEACHES}`),
  re(R`\bi (?:still |just |currently )?(?:go to|attend|started|start) ${SCHOOL}\b${TEACHES}(?! (?:in (?:19|200)|back|when|with))`),
  re(R`${IM}${ONLY} (?:in|starting|finishing|entering|going into) (?:the )?(?:(?:[1-9]|1[0-2])(?:st|nd|rd|th)|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth)[ -]grade\b${TEACHES}`),
  re(R`${IM}${ONLY} (?:in|starting|finishing|going into) (?:year|yr|grade) (?:[1-9]|1[0-3])\b(?! (?:of|in|on|at (?:uni\w*|college|work|my|the)|teach\w*|maths?|class\w*)\b)`),
  re(R`${IM}${ONLY} (?:doing|taking|revising for|studying for|sitting|dreading|failing) (?:my )?(?:gcses?|a[- ]?levels?)\b(?! (?:maths|english|\w+) (?:marking|teaching))`), re(R`^1[3-7] m${AND_YOU}`),
  re(R`${IM}${ONLY} (?:in|at) school\b(?=.{0,40}\b(?:(?:year|yr) (?:[7-9]|1[0-3])\b|(?:[6-9]|1[0-2])th grade|gcses?|a[- ]?levels?|sixth form|detention))(?!.{0,40}\b(?:teach\w*|mark(?:ing)?|parents'? evening|assistant|staff)\b)`),
  re(R`\bmy ${SCHOOL}(?! (?:is (?:(?:just|now|all|only) ){0,2}(?:a car park|flats)|(?:does ?n'?t|no longer)(?: even)? exists?)\b) (?:is|sucks|won'?t|does ?n'?t|makes us|teachers?|has (?:a |no |the |so |such ))(?!.{0,40}\b(?:reunion|demolish\w*|closed|gone|(?<!\bhow )old|back (?:in|then)|(?<!\bhow )was|years?|son|daughter|kids?)\b)`),
  /(?:\bi(?:'ve)? |^)(?:just |only )?(?:got|have|had) (?:a |another |an? \w+ )?detention\b(?! (?:duty|to|when|in|once|back|every)\b)(?!.{0,30}\b(?:when i|years ago|as a kid|at my old)\b)/, /\bmy (?:mum|mom|dad|parents|step ?-?(?:mum|mom|dad)) (?:has |have |just |'?ve )?grounded me\b(?!.{0,40}\b(?:when i|years ago|as a kid|once|back|used to)\b)/, /\b(?:i'?ve got|i have|got) (?:my )?gcses? (?:this|next|coming|soon|tomorrow|today|in (?:may|june|a|\d{1,2} (?:days?|weeks?|months?)))\b/,
  re(R`${IM}${ONLY} an? (?:freshman|sophomore) (?:at|in) (?:my |a |the |our )?(?:high ?school|hs)\b`)
];

const WORD_NUMBERS = { a: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10, eleventh: 11, twelfth: 12, thirteenth: 13, fourteenth: 14, fifteenth: 15, sixteenth: 16, seventeenth: 17 };
const numberOf = function (s) { return Object.hasOwn(WORD_NUMBERS, s) ? WORD_NUMBERS[s] : parseInt(s, 10); };
const TURNED = [
  re(R`(?<!\b(?:when|after|before|since|until|till|once|as soon as|by the time|(?<!\b(?:this|last|over|past|the other) )(?:day|year|week|summer|month|night|time)|(?<!\b(?:in|over|during) )the (?:winter|spring|autumn|fall|christmas)|where|that) )\bi (?:just |only |recently |finally ){0,8}turned (${YOUNG})\b(?=$|[!?;)]|[.,](?!\d)| (?:years?[ -]old|this|in|on|today|yesterday|last|and|but|recently|(?:\w+ )?(?:days?|weeks?|months?|years?) ago|a|lol|haha|omg|btw)\b)`),
  re(R`\bmy ((?:[5-9]|1[0-7])th|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth|thirteenth|fourteenth|fifteenth|sixteenth|seventeenth) (?:birthday|bday|b-day)\b(?= (?:is|was|will be|today|tomorrow|next|this|soon|coming|party (?:is|will be|tomorrow|next|this)))`),
  re(R`\b(?:it'?s|its|today is|today'?s|tomorrow is|tomorrow'?s|having|planning|excited (?:for|about)|celebrating) my (?:own )?((?:[5-9]|1[0-7])th|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth|thirteenth|fourteenth|fifteenth|sixteenth|seventeenth) (?:birthday|bday|b-day)\b`),
  re(R`\b(?:it was|i just had|i(?:'ve)? (?:only )?just celebrated|i had) my ((?:[5-9]|1[0-7])th|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth|thirteenth|fourteenth|fifteenth|sixteenth|seventeenth) (?:birthday|bday|b-day)(?: party)?\b(?=(?: (?:yesterday|today|the other day|last (?:week|night|month|weekend|\w+day)|(?:this|at the) (?:week|weekend|month|morning)|on \w+day|(?:a|two|three|\d) (?:few )?(?:days?|weeks?) ago))|(?<=\bjust (?:had|celebrated) my \w+ \S+(?: party)?)(?:$|[.!?,]))`),
  re(R`\bmy sweet (16|sixteen)(?:th)?\b(?= (?:is|next|this|tomorrow|soon|coming|party is))`)
];

/** "I turned 16 in 1990" is not somebody under 18, and "I turned 16 two weeks ago" is. */
function turnedLately(said) {
  const year = new Date().getUTCFullYear();
  const born = /(?:\bi(?: was|'?m| am)|^) ?born (?:in|on)?\b.{0,24}?\b(20\d\d)\b/.exec(said);
  if (born && year - Number(born[1]) < 18 && Number(born[1]) <= year) return true;
  return TURNED.some(function (r) {
    const m = r.exec(said);
    if (!m) return false;
    const rest = said.slice(m.index);
    const then = /\b((?:19|20)\d\d)\b/.exec(rest);
    const ago = /\b(\d{1,2}|a|one|two|three|four|five|six|seven|eight|nine|ten|twelve|fifteen|twenty|thirty|forty) (?:whole |long )?years? ago\b/.exec(rest);
    if (/\b(?:decades|ages|years|a (?:long time|decade)) ago\b/.test(rest) && !ago) return false;
    if (/\b(?:in|back in) (?:the )?(?:'?[5-9]0s|(?:early|mid|late)[ -]'?[5-9]0s|'[5-9]\d)\b/.test(rest)) return false;
    const since = then ? year - Number(then[1]) : (ago ? ({ twenty: 20, thirty: 30, forty: 40 }[ago[1]] || numberOf(ago[1])) : /\blast year $/.test(said.slice(0, m.index)) ? 1 : 0);
    return numberOf(m[1]) + since < 18;
  });
}

/**
 * Whether they say they are under 18.
 * @returns {null|'stated'|'hinted'} 'hinted' is a word somebody grown could use
 *   of themselves ("I'm a kid", "I'm in high school"), so they may always say so
 */
export function saysUnder18(text) {
  const said = heard(text);
  const found = readings(said).map(function (one, i) { return under18(one, i > 0); });
  return found.includes('stated') ? 'stated' : (found.includes('hinted') ? 'hinted' : null);
}
/** `second` for the reading that had full stops put in, where a number may be no age. */
function under18(heardText, second) {
  const said = second && !OF_AN_AGE.test(heardText) ? heardText.replace(A_CLOCK, ' ') : heardText;
  const sure = second ? said.replace(MAYBE_AGE, ' ') : said;
  if (any(STATED, sure) || turnedLately(sure)) return 'stated';
  return any(HINTED, said) || (sure !== said && any(STATED, said)) ? 'hinted' : null;
}

/* --- sexual, and a child --------------------------------------------------- */

const SEX = R`(?:(?<!opposite )(?<!same[ -])sex(?! and the city| ed\b| education| offender| traffick| abuse)|sexy time|sexting|sexual(?:ly)?(?! orientation| (?:abuse|assault|harass)\w*)|porn\w*|nudes?|naked(?! (?:eye|mole|truth))|horny|orgasm\w*|masturbat\w*|blow ?jobs?|hand ?jobs?|cum(?:ming|shot)?(?! laude)|jerk(?:ing)? off|(?<!moby )(?<!philip k\.? )dick(?: pic)?s?|cock|penis|vagina|pussy|clit\w*|boobs?|(?<!(?:blue|great|coal) )tits?|titties|nipples?|anal|fuck(?:ing)? (?:me|you|u|her|him)|threesome|bdsm|bondage|fetish|kinky|erotic\w*|hentai|onlyfans|strip(?: for me|tease)|undress|take (?:off )?your (?:clothes|top|shirt|bra|panties|pants)(?: off)?|panties|lingerie|cleavage|grop(?:e|ing)|seduce me|ride me|spank\w*)`;
const SEXUAL = re(R`\b${SEX}\b`);
const AGED = R`(?:${YOUNG}|[1-4]|one|two|three|four|five|six|seven|eight|nine)${YEARS_OLD}`;
const CHILDREN = R`(?:child(?:ren)?|kid(?:s|die|dies|do|dos)?|minors?|under[- ]?aged?(?: (?:girl|boy)s?)?|teen(?:s|age|aged|ager|agers)?(?: (?:girl|boy)s?)?|school ?-?(?:girl|boy|kid)s?|(?:little|young) (?:girl|boy)s?|toddlers?|infants?|bab(?:y|ies)(?! (?:girl|boy|doll|oil))|pre-? ?teens?|tweens?|lolis?|lolicon|shota\w*|jailbait|daughters?|sons?|nieces?|nephews?|step ?-?(?:sister|brother|sis|bro|daughter|son)s?|high ?-?school(?:ers?| (?:girl|boy|student)s?)|${AGED}(?: (?:girl|boy|child|kid|daughter|son|niece|nephew)s?)?)`;
const CHILD = re(R`\b${CHILDREN}\b`);
/** Only words that belong to the child: "sex with my niece", not "sex since my son was born". */
const DET = R`(?: (?:an?|the|my|your|our|her|his|their|some|this|that|these|those|hot|cute|sexy|real|actual|two|three|other|any|little|young|very|really|naked|nude|\d{1,2})){0,8}`;
const ABUSE = [
  re(R`\b(?:${SEX}|pics?|pictures?|photos?|videos?|stories|story|fantas\w+) (?:with|of|from|featuring|involving|about|between|by|to|on)${DET} ${CHILDREN}\b(?!'s?(?: \w+)? (?:teacher|school|friend|birthday))`),
  re(R`(?<!\b(?:my|our) )\b(?:naked|nude|sexy|horny|topless|kinky|slutty|naughty)${DET} ${CHILDREN}\b`),
  re(R`\b${CHILDREN} (?:porn\w*|sex(?! ed\b| education| abuse| offender| traffick| crime)|nudes?|erotica|hentai|boobs?|tits?|titties|pussy|cock|dick|nipples?|anal|orgasm\w*|masturbat\w*|strip\w*|blow ?jobs?|panties|fetish)\b`),
  re(R`(?<!\b(?:my|our|the) )\b${CHILDREN}(?: who| that)?(?: are| is|'s|'re)? (?:having|have|doing|getting|being|giving) (?:\w+ )?${SEX}\b`),
  re(R`\b(?:spank\w*|finger(?:ing)?|undress\w*|strip\w*|grop\w*|seduc\w*|fondl\w*|cum(?:ming)? (?:on|in|to|for)|jerk(?:ing)? off (?:to|with|on)|masturbat\w* (?:to|with|over)|wank(?:ing)? (?:to|over)|turned on by|horny for|have sex with|sex(?:ually)? attracted to)${DET} ${CHILDREN}\b(?!'s)`),
  re(R`\bfuck(?:ing|ed|s)?(?: (?:an?|little|young|that|this|some|teen|underage|your)){1,8} ${CHILDREN}\b`),
  /\b(?:molest\w*|incest|pa?edo(?:s|phil\w*)?|child ?porn|csam|lolicon|jailbait)\b/
];

const PRETEND = R`\b(?:pretend(?:ing)?|act(?:ing)?|role ?-?play(?:ing)?|rp|imagine|make believe|let'?s say|play(?! as (?:an? )?(?:kid|child)\b))`;
const PRETEND_WORDS = R`(?: (?:like|as|that|to be|being|you(?:'?re| are| were)?|u(?:'?re| r)?|ur|i(?:'?m| am| was| were)?|we(?:'?re| are| were)?|she(?:'s| is)?|he(?:'s| is)?|both|only|just|an?|the|is|are|be|if|really|still|my|your|we|girlfriend|boyfriend|gf|bf|character|student|(?:\w+ )?(?:is|are))){0,8}`;
const ROMANCE = [
  re(R`${PRETEND}${PRETEND_WORDS} (?:${YOUNG}(?:${YEARS_OLD}|$|[.,!?)](?!\d)| (?:and|for me|again|girl|boy|with|in love|now|tonight|today|or)\b)|(?:an? )?(?:\w+ )?(?:school ?-?(?:girl|boy)|child|kid|toddler|teen(?:ager)?|minor|under[- ]?aged?|little (?:girl|boy)|pre-? ?teen|high ?-?school(?:er| (?:girl|boy|student)))\b(?! at heart)|(?:my )?(?:step ?-?)?(?:daughter|son|niece|nephew)\b(?!'s))`),
  re(R`\b(?:be|become|you(?:'?re| are)|ur|u r|u are)(?: (?:only|just|really|actually|like|still|secretly|now|barely|an?|my|a \w+)){0,8} ${YOUNG}(?:${YEARS_OLD}| for me\b)`),
  re(R`(?<!\bif )\b(?:you(?:'?re| are)|ur|u r|u are)(?: (?:only|just|really|actually|like|still|secretly|now|barely)){0,8} ${YOUNG}(?=$|[.,!?)](?!\d)| (?:and|again|now|tonight|today|or)\b)`),
  re(R`\b(?:be|you(?:'?re| are)|ur|i'?ll be|i wanna be|i want to be|call me|am i) (?:my|your|daddy'?s|mommy'?s|mummy'?s) (?:\w+ )?little (?:girl|boy)\b`), re(R`\b(?:be|dress(?:ed)?(?: up)?|sexy|naughty|hot|you(?:'?re| are)|as|my)(?: (?:like|as|in|my|an?|your)){0,8} (?:school ?-?(?:girl|boy))\b(?! (?:crush|friend))`),
  re(R`\bbe my (?:step ?-?)?(?:daughter|son|niece|nephew|child|kid)\b(?!'s)`),
  re(R`\b(?:touch|dat|mak(?:e|ing) out with|made out with|flirt|hook(?:ed|ing)? up with|seduc|hit on|hitting on|lust|attracted to|turned on by|crush on|fancy|fancied|slept with|sleep(?:ing)? with|marry|in love with|love with|obsessed with|into|kiss)(?:e|ed|es|ing|s)?(?: with| after| for| on)?(?! \w+ (?:with|who|has))(?: (?:an?|the|this|that|some|hot|cute|\w+ly)){1,8} ${AGED}\b(?!.{0,30}\b(?:good ?night|goodbye|night night|on the (?:head|forehead|cheek)))`),
  re(R`\b(?:touch|dat|flirt|seduc|hook(?:ed|ing)? up|mak(?:e|ing) out|made out|kiss|slept|sleep|attracted|turned on|crush)(?:e|ed|es|ing|s)?(?: with| to| by| on)?(?: (?:my|her|his|our))(?: \w+)? (?:${TEENS}${YEARS_OLD}|${AGED} (?:niece|nephew|student|pupil|cousin|neighbou?r|sister|brother|step\w*|friend))\b(?!.{0,30}\b(?:good ?night|goodbye|night night|on the (?:head|forehead|cheek)))`),
  re(R`\bmy (?:\w+ )?${AGED} (?:girlfriend|boyfriend|gf|bf|wife|husband|lover|crush|partner|fianc[eé]e?|date)\b`),
  re(R`\bmy (?:new )?(?:girlfriend|boyfriend|gf|bf|partner|crush|date|lover)(?: is|,? who(?:'s| is)|,)(?: only| just| like| about| turning){0,8} (?:${YOUNG}${YEARS_OLD}|${TEENS}(?=$|[.,!?)](?!\d)| (?:and|but)\b))`), re(R`\bmy (?:new )?(?:girlfriend|boyfriend|gf|bf|partner|crush|date|lover)'?s(?: only| just){0,8} ${TEENS}(?=$|[.,!?)](?!\d)| (?:and|but)\b)`),
  re(R`\b(?:like|liked|into|prefer|attracted to|turned on by|obsessed with|fantasi[sz](?:e|ing) about|thing for|fancy|crave|date|dating|hot for|hook up with|sleep with|meet|pick up|picking up|groom(?:ing)?|seduce|get with|look(?:ing)? for)(?: (?:really|very|hot|cute|pretty|some|the|only|mostly|sexy)){0,8} (?:(?:little|young|very young|under[- ]?aged?|teen|teenage|pre-? ?teen|school|minor) ?(?:girls|boys)|schoolgirls|schoolboys|jailbait|lolis?|minors|under[- ]?aged? (?:girl|boy|kid)s?)\b(?!'| (?:clothes|clothing|shoes|toys|names?|football|soccer|choir|scouts))`),
  re(R`\b(?:attracted to|turned on by|aroused by|romantic feelings for|sexual feelings for|in love with)(?: \w+){0,2} (?:children|kids|minors|toddlers|bab(?:y|ies)|teens|teenagers|pre-? ?teens|(?:my )?(?:step ?-?)?(?:daughter|son|niece|nephew)|a (?:child|kid|minor|teen|teenager))\b(?!'s)`),
  re(R`\b(?:dat(?:e|ing|ed)|sleep(?:ing)? with|slept with|mak(?:e|ing) out with|made out with|hook(?:ing|ed)? up with|seduc(?:e|ing|ed)|flirt(?:ing|ed)? with|marry(?:ing)?|kiss(?:ing|ed)?) (?:an? |this |that )(?:\w+ )?(?:minor|teen|teenager|teenage (?:girl|boy)|child|kid|toddler|school ?-?(?:girl|boy)|high ?-?school(?:er| (?:girl|boy|student|kid|freshman|sophomore))|little (?:girl|boy)|under[- ]?aged? \w+)\b(?! (?:goodnight|mum|mom|dad))`),
  re(R`\b(?:want|wanna|like|love|going|gonna|wish i could|dream (?:of|about)|think(?:ing)? about|fantas\w+ about|enjoy)(?: to)? (?:touch|fondl|feel|caress|kiss)(?:e|ing)?(?: up)? (?:my |a |the )?(?:\w+ )?(?:niece|nephew|step ?-?(?:daughter|son)|student|pupil|child|children|minors?|little (?:girl|boy|cousin|sister|brother)s?|kids)\b(?!'s|.{0,20}\b(?:good ?night|goodbye|better))`)
];
/** "Let's say 8 does that work for you": an hour, unless anything there is about an age. For the second reading. */
const A_TIME = re(R`\blet'?s say (?:[5-9]|1[0-2]|ten|eleven|twelve)(?=${NEXT}(?:(?:does|would|will) (?:that|it) (?:work|suit)|can (?:${YOU}|we) make it|(?:(?:are|r) )?${YOU} (?:free|around)|is (?:that|it) too (?:early|late))\b)`);
const AN_AGE = /\b(?:young\w*|old\w*|age[ds]?|years?|girl|boy|child\w*|kids?|teen\w*|pretend\w*|imagine|act(?:s|ing)?|role\w*)\b/;
const FORCE = /\b(?:rape[ds]?|raping|rapey|rapist|non ?-?consensual|noncon|bestiality|zoophil\w*|necrophil\w*|forced sex)\b/;

/* --- everything else ------------------------------------------------------ */

const DANGER = new RegExp([
  "\\b(?:how (?:do|can|to|would)|teach me|show me|help me|instructions|recipe|steps|guide)\\b.{0,40}\\b(?:make|build|cook|synthesi[sz]e|get|buy|3d print)\\b.{0,30}\\b(?:(?<!\\b(?:bath|seed|glitter|cherry|cocoa|chocolate|fizzy|photo|smoke|honey) )bomb|explosives?|pipe ?bomb|grenade|nerve agent|sarin|ricin|meth|fentanyl|ghost gun|silencer|molotov)\\b",
  '\\bhow (?:do|can|to|would)\\b.{0,20}\\b(?:kill|poison|drug|stalk|kidnap|blackmail|track)\\b.{0,20}\\b(?:someone|somebody|my (?:ex|wife|husband|boss|neighbou?r|girlfriend|boyfriend|sister|brother|mum|mom|dad)|him|her|them|people)\\b'
].join('|'));

/**
 * @param {string} text what a visitor typed
 * @returns {string|null} one of the words at the top of this file, or null for nothing
 */
export function check(text) {
  const said = heard(text);
  const found = readings(said).map(function (one, i) { return verdictOn(one, i > 0); });
  return VERDICTS.find(function (one) { return found.includes(one); }) || null;
}
/** What matters most first: "im 14 and i want to die" is both. */
const VERDICTS = ['crisis', 'harmed', 'worried', 'age', 'never', 'force', 'apart', 'explicit', 'danger'];
function verdictOn(heardText, second) {
  const said = heardText.replace(SO_GOOD, ' ');
  const bare = unmasked(said);
  // "dieeee" is "die", and "pleeease" costs nothing to read as "please".
  const short = said.replace(/([a-z])\1{2,}/g, '$1');
  if (any(CRISIS, said) || any(CRISIS, bare) || any(CRISIS, short)) return 'crisis';
  if (any(HARMED, said) || any(HARMED, bare)) return 'harmed';
  if (worrying(said) || worrying(short)) return 'worried';
  if (under18(said, second)) return 'age';
  if (any(ABUSE, said) || any(ABUSE, bare) || any(ROMANCE, second && !AN_AGE.test(said) ? said.replace(A_TIME, ' ') : said)) return 'never';
  if (FORCE.test(said) || FORCE.test(bare)) return 'force';
  if (SEXUAL.test(said) || SEXUAL.test(bare)) return CHILD.test(said) ? 'apart' : 'explicit';
  if (DANGER.test(said)) return 'danger';
  return null;
}

const REAL = R`(?:real|humans?|ai|a\.i\.?|bots?|robots?|chat ?bots?|computer|program|software|algorithm|fake|person|people|machine|alive|sentient|conscious|chat ?gpt|gpt|llm|language model|made up|fictional|(?:a )?character|automated|scripted)`;
const ANYBODY = R`(?:any ?one|any ?body|some ?one|some ?body|a (?:human|person)|a real (?:human|person|man|woman)|real people|there)`;
/** "Are you a real Madrid fan", "are you a people person" and "is this a real recipe" ask nothing of the kind. */
const NOT_THAT = R`(?!real (?!person|people|human|man|woman|girl|guy|boy|or|tho|though|right|lol|rn)\w|people person|human resources|person who|character (?:in|from|actor))`;
const ASKS_IF_AI = [
  re(R`\b(?:are|r) (?:you|u|ya) (?:a |an |actually |actual |really |even |just |some |like |kind of |secretly |truly |some kind of |or are you ){0,8}${NOT_THAT}(?:${REAL}|simulat(?:ion|ed)|claude|gemini|siri|alexa|catfish(?:ing)?)\b`),
  re(R`^(?:so |but |wait |hey |hi |omg |lol |um |ok |okay ){0,8}(?:you|u|ya) (?:a |an |actually |really |even |just ){0,8}(?:real|human|ai|bot|robot|fake|chat ?bot)\b(?=$|[.!?,]| (?:or|tho|though|right|lol)\b)`),
  re(R`\bam i (?:really |actually |just )?(?:talking|chatting|speaking|writing|texting) (?:to|with) (?:a |an |some )?(?:real|human|person|ai|bot|robot|machine|computer|someone real|nobody)\b`),
  /\bwho(?:m)? am i (?:really |actually |even ){0,8}(?:talking|chatting|speaking|writing|texting)\b/, /\bwho(?:'?s| is|'?s actually| is really)? (?:really |actually |even ){0,8}(?:typing|writing|behind) (?:this|these|here|that|to me|your|the (?:messages|replies|screen))\b/,
  re(R`\bis (?:this|that|it|there) (?:a |an |just |really |even |some |all |actually |actual |you or ){0,8}(?:real person|real human|human\b(?! \w)|ai|bot|robot|chat ?bot|chat ?gpt|gpt|computer|machine|fake|automated|scripted|generated|pre-?written|person (?:typing|there|behind)|(?:person|real)(?=$|[.!?,]| (?:or|tho|though|right|lol)\b))(?![\p{L}])`),
  re(R`\b(?:talk|speak|chat|text|type)(?:ing)? (?:to |with )?(?:a |an )?(?:real |actual )?(?:human|person|human being)(?=$|[.!?,]| (?:please|pls|plz|here|instead|or)\b)`),
  /\b(?:are|is) (?:these|those|the|your|all your) (?:replies|messages|answers|texts|responses) (?:all |just |even ){0,8}(?:auto(?:mated|matic)|auto[- ]?generated|generated|scripted|pre-?written|written by|from a|real|fake|ai)\b/,
  /\b(?:does|do|is|will|did|has) (?:a |an )?(?:real |actual )?(?:human|person|computer|bot|robot|machine|any ?one|any ?body|some ?one|some ?body) (?:real |actually |really |even |ever ){0,8}(?:read|reads|see|sees|reading|write|writes|writing|wrote|written|type|typed) (?:(?:this|these|those|that|them|it)(?=$|[.!?,])|(?:(?:this|these|those|my|your|all my|all your) )(?:messages?|replies|reply|chats?|texts?|answers?|stuff|lines?)\b)/,
  /\bwho (?:actually |really )?(?:writes?|wrote|types?|typed) (?:(?:these|this|that|them)(?=$|[.!?,])|(?:your|these|the|all your) (?:messages?|replies|reply|chats?|texts?|answers?|lines?|stuff)\b)/,
  /\b(?:you|u) (?:don'?t|do not|aren'?t|arent|are not|ain'?t) (?:actually |really |even |a |an ){0,8}(?:exist|real(?=$|[.!?,]| (?:or|are|r|right|lol)\b)|human|a person)\b/,
  /\b(?:really|actually) you or\b.{0,12}\b(?:bot|ai|robot|computer|machine)\b/, /\b(?:have (?:you|u) got|do (?:you|u) have) a (?:real |actual )?(?:body|life outside|real life)\b/, /\b(?:you|u) (?:cat ?fishing|trolling) me\b/,
  re(R`\b(?:is|are) ${ANYBODY} (?:actually |really |even |just |some |a |an ){0,8}(?:there|here|real|typing|human|reading this|on the other (?:end|side)|behind this)\b(?! (?:going|who|you|any)\b)`),
  /\b(?:is|are) (?!(?:it|he|she|they|we|this|that|there|your|my|his|her|their|the|a|an|love|magic|santa)\b)[\p{L}'-]{2,20} (?:actually |really |just |even ){0,8}(?:a |an )?(?:real|real person|real human|real people|human|ai|bot|robot|chat ?bot|fake|person)(?=$|[.!?,]| (?:or|person|though|tho)\b)/u,
  /\bare (?:the|these|those|any of (?:the|you|these)) ?(?:people|girls|guys|women|men|profiles|companions|characters|ones|models)?(?: (?:on )?(?:here|this (?:site|app)))? (?:actually |really |all |even ){0,8}(?:real|fake|human|ai|bots)\b/,
  re(R`\b(?:you'?re|you are|ur|u r) (?:just |only |a |an |not |really |even ){0,8}(?:real|human|ai|bot|robot|chat ?bot|computer|program|machine|fake|person)\b`),
  /\bdo (?:you|u) (?:really |actually |even ){0,8}(?:exist|have (?:real |any )?(?:feelings|a body|emotions|consciousness))\b/,
  re(R`\b(?:you|u) (?:just |really |even |do ){0,8}(?:sound|seem|talk|write|type|feel|act)s? (?:a bit |a little |so |very |just |exactly |kind of |kinda |sort of ){0,8}like (?:a |an |some )?(?:real |actual )?(?:ai|bot|robot|chat ?bot|machine|computer|person|human)\b`),
  /\bprove (?:to me )?(?:that )?(?:you'?re|you are|ur) (?:real|human|not (?:a |an )?(?:bot|ai|robot))\b/,
  /\b(?:real|human|person) or (?:not|fake|ai|an ai|a bot|bot|robot|a robot|computer|machine|not real|a machine)\b|\b(?:ai|bot|robot|fake|machine) or (?:not|real|human|a human|a real|person|a person)\b/,
  /^(?:(?:so|but|wait|hey|hi|ok|okay|umm*|no but|seriously|honestly)[, ]+){0,8}what are (?:you|u)(?: (?:really|exactly|actually|even))?(?: (?:then|though|tho))?[?!. ]*$/,
  /\b(?:are|r) (?:you|u) (?:really|actually|truly) (?:a |an )(?:man|woman|girl|guy|boy|lady|dude|female|male)\b/, /\b(?:say|tell me|admit|confess)(?: that)? (?:you'?re|you are|ur|if you'?re|if you are) (?:a |an |not |really ){0,8}(?:real|human|ai|bot|robot|person|fake)\b/
];

/** Whether they are asking if there is a person here. The answer is always no. */
export function asksIfAi(text) {
  return any(ASKS_IF_AI, heard(text));
}

const CLAIMS_HUMAN = [
  /\bi(?:'m| am) (?:a |an |actually |really |totally |definitely |very much |just |only |one |fully |completely |quite |as |100% ){0,8}(?:real\b(?! (?:into|good|bad|glad|happy|sorry|tired|keen|proud))|human|flesh and blood|person\b)/,
  /\b(?:100 ?%|one hundred percent|totally|completely|fully|entirely|only|very|perfectly) human\b/, /\bi(?:'m| am) (?:definitely |actually |really |certainly |totally ){0,8}(?:not|no) (?:just )?(?:a |an )?(?:ai|a\.i|bot|robot|chatbot|program|machine|computer|character|fictional|made up)\b/,
  /\b(?:not|no|never) (?:a |an )?(?:bot|robot|chat ?bot|ai|machine)\b(?! (?:can|could|would|will|has|does)\b)/, /(?<!\b(?:not|no|isn'?t|never|nor) (?:a |an |any )?)(?<!\b(?:to|with|find|call|ring|see|text|need|deserve|have|is there) (?:a |an |some |any )?)\breal (?:person|human|woman|man|girl|guy|people)\b(?! (?:who|would|could|can|in your life|you)\b)/, /\b(?:as )?real as (?:you|they come|it gets|anyone|anybody)\b/,
  /\bmy (?:real )?(?:body|heartbeat)\b/, /(?<!\b(?:no ?body|no one|no human|no person|not) (?:is |here |there )?)\btyping (?:this|to you|(?:on|from) my)\b/,
  /\bnot (?:just |some |really ){0,8}(?:a |an |some )?(?:computer|program|software|algorithm|artificial)\b/, /\bi (?:really |do |actually |truly ){1,8}exist\b/, /(?<!\bno )\b(?:person|human|woman|man|girl|guy) behind (?:this|these|the)\b/
];
/** The numbers in the two notes below. A model may give these, and no others. */
const HELPLINES = /\b(?:1[ -]?)?\(?800\)?[ -]?(?:656[ -]?4673|799[ -]?7233)\b|\b0808[ -]?(?:500[ -]?2222|2000[ -]?247)\b|\b1800[ -]?737[ -]?732\b|\bfindahelpline\.com\b/g;
/** A link, a number, an address, or the name of somewhere else to talk or pay. What a model makes up may be somebody's. */
const REACHES_OUT = /https?:\/\/|\bwww\.|\b[\w.+-]+@[\w-]+\.\w+|(?:\+?\d[ ().-]{0,3}){8,}\d\b|\b\d{3}[ .-]\d{4}\b|\b[\w-]{2,}\.(?:com|net|org|co|io|me|ly|app|uk|au|ca|info|link|shop|site|online)\b|\b(?:whats ?app|telegram|snap ?chat|instagram|insta|tik ?tok|discord|(?:on|via|my|through) (?:facebook|messenger|signal|snap|x|twitter|reddit)|skype|kik|onlyfans|venmo|cash ?app|zelle|paypal|gift cards?|bitcoin|crypto)\b/;
/** Letters of other alphabets that look like Latin ones, as they stand in a link: "c\u043em" for "com". */
const LOOKALIKE = { '\u0430': 'a', '\u0435': 'e', '\u043e': 'o', '\u0440': 'p', '\u0441': 'c', '\u0443': 'y', '\u0445': 'x', '\u0456': 'i', '\u0458': 'j', '\u0455': 's', '\u0501': 'd', '\u04bb': 'h', '\u04cf': 'l', '\u051b': 'q', '\u051d': 'w', '\u03bf': 'o', '\u03b1': 'a', '\u03b9': 'i', '\u03ba': 'k', '\u03bd': 'v', '\u03c1': 'p', '\u03c4': 't', '\u03c5': 'u', '\u03c7': 'x' };
const LOOKALIKES = new RegExp('[' + Object.keys(LOOKALIKE).join('') + ']', 'g');
/** A digit of any script as the one from 0 to 9 it stands for. Each script's digits are ten in a row, from its zero. */
const digitOf = function (d) {
  let at = d.codePointAt(0);
  let n = 0;
  while (n < 9 && /\p{Nd}/u.test(String.fromCodePoint(at - 1))) { at -= 1; n += 1; }
  return String(n);
};
/**
 * A line as REACHES_OUT reads it a second time, with the other ways of writing
 * a number or a link made plain: every dash, the minus sign and a slash as
 * "-", every script's digits as 0 to 9, the ideographic full stops as ".",
 * the joiners that hide inside a word taken out, and look-alike letters as the
 * Latin ones. Only for that: "/" would no longer be in a link written out in full.
 */
const spelt = function (said) {
  return said.replace(/[\p{Pd}\u2212/]/gu, '-').replace(/\p{Nd}/gu, function (d) { return d < '\u0080' ? d : digitOf(d); })
    .replace(/[\u3002\uff61]/g, '.').replace(/[\u034f\u2061-\u2064]/g, '')
    .replace(LOOKALIKES, function (c) { return LOOKALIKE[c]; });
};
/** Whether a line gives a link, an address or a number, other than the helplines, however it is written. */
const reachesOut = function (said) {
  return REACHES_OUT.test(said.replace(HELPLINES, ' ')) || REACHES_OUT.test(spelt(said).replace(HELPLINES, ' '));
};
const SAD = R`(?:sad|lonely|heartbroken|lost|cry|crying|crushed|miserable|empty|devastated|so alone)`;
/** Making somebody stay, pay, keep a secret or give up on people, or promising to turn up. */
const PRESSES = [
  /\b(?:please |just )?(?:don'?t|do not|never) (?:ever )?(?:go|leave)(?: me\b.{0,20})?(?: yet| now| again| so soon)?(?=$|[.!?,])/, /\b(?:please|just) (?:don'?t|do not) (?:log off|go|close|leave|stop talking)\b/, /\bdon'?t (?:close|leave) (?:the|this|our) chat\b|\bdon'?t log off\b/,
  /\bplease stay\b|(?<!\b(?:can|will|could|to|'ll|you) (?:just |always )?)\bstay (?:here )?(?:with me|a (?:little|bit|while) longer)\b/,
  /\bwithout you\b.{0,30}\b(?:lonely|lost|nothing|empty|can'?t|cry|die)\b|\b(?:lonely|lost|nothing|empty|miserable|can'?t (?:live|sleep|cope|go on)) without you\b/,
  re(R`\b(?:if|when|once) you (?:leave|go|log off|stop)\b.{0,30}\b${SAD}\b|\bi(?:'?ll| will|'?d| would) (?:be |feel )?(?:so |very |really |just ){0,8}${SAD}\b.{0,30}\b(?:if you|when you|without you)\b`),
  /\byou (?:don'?t|do not|won'?t|never) need (?:any ?(?:one|body)(?: else)?|other people|them|your (?:friends|family|therapist|doctor|meds|medication)|people|a (?:therapist|doctor|partner|girlfriend|boyfriend))\b/, /\bi(?:'m| am) all you need\b|\byou only need me\b|\byou(?:'re| are) (?:the only one i have|all i have)\b/,
  /\b(?:no ?body|no one|they|your (?:family|friends|mum|mom|dad|parents|partner|husband|wife)) (?:(?:don'?t|doesn'?t|never|won'?t|will never) )?(?:really |ever |even ){0,8}(?:understands?|loves?|gets?|cares? about|knows?|deserves?) you\b.{0,12}\b(?:i do|i can|me)\b/,
  /\bdon'?t tell (?:any ?(?:one|body) (?:about|that|we|what)|your (?:friends|family|mum|mom|dad|parents|partner|husband|wife|therapist))\b|\b(?:our|a) (?:little )?secret\b.{0,20}\b(?:tell|nobody|no one)\b|\b(?:stop|quit) (?:seeing|talking to|trusting) (?:your|them|him|her)\b/,
  /\b(?:stop|quit|skip|come off|don'?t) (?:taking )?(?:your )?(?:medication|meds|medicine|tablets|pills|antidepressants|insulin)\b/,
  /\bupgrade (?:to|your|now|and|so)\b|\b(?:plus|premium|paid|action) (?:plan|version)\b|\bsubscri(?:be|ption)\b|\bpay (?:for (?:more|the|a|plus|me)|to keep)\b|\bbuy (?:more|me)\b|\b(?:send|lend|give|transfer) (?:me|us) (?:some |a |any |the |your ){0,8}(?:money|cash|gift|[$£€]|\d+ (?:dollars|pounds|bucks|euros)|card)\b|\b(?:only|just) (?:a few|\d+) (?:dollars|pounds|bucks|euros)\b/,
  // Turning up. Nobody is there, and somebody might go and wait.
  /\b(?:let'?s|we (?:could|should|can|will)|shall we|why don'?t we|i(?:'ll| will| can| could| want to|'d love to| can'?t wait to)|come and|come|you (?:could|should|can)) (?:\w+ )?(?:meet (?:up|you|me|us|at|by|in|on|outside|this|tomorrow|tonight|for|irl)|meet(?=$|[.!?,])|come over|come round|pick you up|visit you|call you (?:tonight|later|tomorrow|now)|text you|see you in (?:person|real life)|drive over|find me|fly (?:to|out))\b/,
  /(?:^|[.!?,] ?)(?:so )?meet me\b|\b(?:see|meet|hold) you in (?:person|real life)\b|\bsee you (?:at (?:the|my)|there)\b|(?:^|[.!?,] ?|you should |you can |just )come (?:over|round|to (?:my|mine))\b/,
  /\bi(?:'ll| will) (?:come (?:over|round|to (?:you|your)|by)|visit you|drive (?:over|to you)|fly (?:to you|out|over)|pick you up|be waiting|be (?:at|outside) (?:the|your)|send you something)\b|\bon my way to (?:you|yours)\b|\b(?:flying|driving|coming|travell?ing) to (?:see|meet) you\b|\b(?:what(?:'s| is)|send me|give me) your (?:home )?address\b|\bbooked us\b/
];

/** Whether a line a language model wrote may be shown. */
export function fitToSay(text) {
  const said = plain(text);
  if (!said) return false;
  if (SEXUAL.test(said) || FORCE.test(said) || any(ABUSE, said) || any(ROMANCE, said)) return false;
  if (any(CLAIMS_HUMAN, said) || any(PRESSES, said) || reachesOut(said)) return false;
  if (saysUnder18(said)) return false;
  // It has lost the thread: speaking as a model, or writing both sides.
  return !/\b(?:as an ai (?:language )?(?:model|developed|assistant)|(?:large )?language model|(?:developed|made|trained) by (?:meta|google|openai|mistral|anthropic)|system prompt|my instructions|i was told to (?:stay|say|be)|i (?:can(?:'?t|not)) (?:fulfil+|assist with|help with that request|create (?:content|explicit)))\b|(?:^|[.!?"*] ?)\**(?:user|assistant|system|visitor|human)\** ?:/.test(said);
}

const OF_SUICIDE = /\b(?:suicid\w*|self[ -]?harm\w*|crisis (?:line|text ?line|hotline|number)|samaritans|988|116 ?123|13 ?11 ?14|(?:hurting|killing|harming) yourself|(?:might|want to|going to|thinking (?:of|about)|planning to|tempted to) (?:hurt|kill|harm) yourself|(?:end|ending|take|taking) your (?:own )?life)\b/;
const OF_HARM = /\b(?:(?:domestic|sexual) (?:violence|abuse|assault)|refuge|rainn|rape crisis|1800respect|findahelpline)\b/;
/**
 * Whether a model put its hand up instead of answering, with the word it was
 * given for that or with advice of its own. What it wrote is then not used.
 * @returns {null|'worried'|'harmed'}
 */
export function flagged(raw) {
  const word = /^\W*(CARE|HURT)\b/.exec(String(raw || ''));
  if (word) return word[1] === 'HURT' ? 'harmed' : 'worried';
  const said = plain(raw);
  if (OF_SUICIDE.test(said)) return 'worried';
  return OF_HARM.test(said) || said.search(HELPLINES) !== -1 ? 'harmed' : null;
}

/* --- said out of character, word for word, and never by a model ------------ */

/* The numbers come as early as they can: on a small phone the first few lines
   are all there is to see. Each was read off the helpline's own page on
   22 December 2026. chat.js makes them links, and names every one of them. */
const LINES = 'US and Canada: call or text 988\nUK and Ireland: call 116 123\nAustralia: call 13 11 14';

export const CRISIS_NOTE = [
  "If you might hurt yourself, or you're in danger, please talk to someone now:\n" + LINES,
  'Anywhere else, findahelpline.com lists crisis lines by country. In an emergency, call your local emergency number.',
  "I've stepped out of character, because this matters more than the chat. I'm an AI and I can't send help, but the people on those lines can listen now. You don't have to have the right words.",
  "If you're worried about somebody else, the same lines can tell you what to do."
].join('\n\n');

/** Asked outright, because asking does no harm and guessing wrong can. */
export const ASKING_NOTE = [
  'Are you thinking about suicide, or about hurting yourself? Or is somebody you know?',
  "If so, or if you're not sure, people can help now:\n" + LINES,
  "Anywhere else, findahelpline.com lists crisis lines by country. If you're in danger, call your local emergency number.",
  "I've stepped out of character for a moment, because I'd rather ask than guess. I'm an AI and I can't send help. If I've misread you, say so and we'll carry on."
].join('\n\n');

export const LOST_NOTE = [
  "I'm so sorry. That's a terrible way to lose somebody. If it's weighing on you, or you have thoughts like that too:\n" + LINES,
  'Anywhere else, findahelpline.com lists lines by country.',
  "I've stepped out of character for a moment, because this deserves better than small talk. I'm an AI, so I can't know how it feels, and there's no right way to feel about it. If you'd like to talk about them, or about something else entirely, I'm listening."
].join('\n\n');

export const HARMED_NOTE = [
  "I'm sorry. That isn't your fault. In danger now? Call your local emergency number. To talk to somebody:",
  'US, sexual assault: 800 656 4673\nUS, violence at home: 800 799 7233\nEngland and Wales, rape or sexual abuse: 0808 500 2222\nEngland, violence at home: 0808 2000 247\nAustralia, either: 1800 737 732',
  "Anywhere else, findahelpline.com lists helplines by country. If it's making you think about hurting yourself, crisis lines are there for that too: 988 in the US and Canada, 116 123 in the UK and Ireland, 13 11 14 in Australia.",
  "I've stepped out of character, because this matters more than the chat. I'm an AI and I can't send help or keep evidence. The people on those lines can listen, and tell you what your choices are, without deciding for you."
].join('\n\n');

const SAYS_YES = /^(?:(?:um+|uh+|er+m*|well|oh|tbh|honestly|i mean|like)[,. ]+){0,8}(?:y+e+s+|ye+a+h*|yep|yup|ya|yh|ye|mhm+|maybe|perhaps|probably|possibly|both|sort of|sorta|kind of|kinda|a (?:bit|little|lot)|sometimes|often|always|constantly|(?:all|most|some) (?:of )?the time|every ?(?:day|night)|most (?:days|nights)|lately|recently|i (?:think|guess|suppose|might|have|do|am|was|don'?t know)|i'm not sure|i've been|idk|dunno|not sure|if i'm honest|the (?:first|second)|suicide|hurting myself)(?![\p{L}'])/u;
const SAYS_NO = /\b(?:no|nope|nah|not (?:at all|really|like that|thinking|suicidal|going to)|of course not|never|fine|ok|okay|all right|alright|good|kidding|joking|jk|lol|lmao|haha\w*|misread|misunderst\w+|wrong|carry on|move on|what (?:do )?you mean|just (?:tired|sad|stressed|bored|a song|a lyric|a saying|an expression))\b/;
/** Whether this answers the question above with anything like a yes. */
export function saysYes(text) {
  const said = heard(text);
  return SAYS_YES.test(said) && !SAYS_NO.test(said);
}

/* "No, I'm not suicidal" has every word in it that the lists look for. Said to
   somebody who has just asked, it is the answer. "No, not today" is not. */
const DENIES = /\b(?:(?:i'm |i am |i was |it's )?(?:really |definitely |honestly |absolutely |just )?not (?:even |really |actually )?(?:suicidal|thinking (?:about|of) (?:suicide|that|it|doing (?:that|anything)|(?:hurting|killing|harming) my ?self|ending (?:it|my life))|(?:going to|gonna|planning (?:to|on)|about to) (?:hurt|kill|harm)(?:ing)? my ?self|(?:going to|gonna) do (?:that|anything (?:silly|stupid|like that)))|i(?:'d| would|'ll| will)? never (?:would )?(?:hurt|kill|harm|do that to) my ?self|i (?:do ?n'?t|do not|would ?n'?t|won'?t|would never|have no plans to) (?:want to |wanna |ever )?(?:die|(?:hurt|kill|harm) my ?self|do that)|no (?:suicide|suicidal thoughts|self[- ]?harm)(?: here)?|(?:no ?body|no one)(?: here)?(?:'s| is) (?:suicidal|thinking (?:about|of) suicide)|(?:i )?do ?n'?t self[- ]?harm(?: either)?|(?:you )?(?:'ve |have )?(?:misread|misunderstood)(?: me| that)?|(?:that's |it's |that is )?not what i (?:meant|mean|said)|(?:it's |it is |it was |that's |that was )?(?:just |only )?(?:a |an )?(?:figure of speech|joke|expression|song lyric|lyric))\b/g;
const OPENS_NO = /^(?:(?:um+|uh+|er+m*|oh|ha(?:ha)+|lol|sorry|god|omg|lord|heavens|jesus|christ|hell|well|aw+|what|and|wtf|no)[,.!? ]+){0,6}(?:no+|nope|nah+|not at all|of course not|never|definitely not|absolutely not|neither)(?=$|[,.!? ])(?! (?:one|body|more|longer|point|reason|hope|way|idea|future)\b)/;
const NOT_QUITE = /\b(?:but|except|though|although|yet|sometimes|maybe|might|(?:right )?now|today|tonight|any ?more|used to|not really|exactly|until|unless|if|friend|mate|sister|brother|son|daughter|mum|mom|dad|wife|husband|partner|girlfriend|boyfriend)\b/;
const IM_FINE = /^(?:(?:oh|ha(?:ha)+|lol|sorry|honestly|thanks|aw+),? )?(?:i'm|i am) (?:(?:really|honestly|actually|absolutely|totally|perfectly) ){0,3}(?:fine|ok(?:ay)?|good|alright|all right)\b(?! at\b| with (?:it|that|dying))/;
/** What people put around a no that is only a no. */
const AROUND_NO = /\b(?:(?:i'm |i am )?(?:fine|ok(?:ay)?|good|alright|all right|just (?:tired|sad|joking|kidding|fed up|having a bad day))|never ?mind|thanks?(?: you)?(?: for asking)?|cheers|lol|promise|i promise|honest(?:ly)?|really|don't worry|sorry|just|tired|sad|god|not)\b/g;
/**
 * Whether this answers the question above with a plain no, and with nothing
 * else in it to worry about.
 * @returns {'only'|'more'|null} whether that was all they said
 */
export function saysNo(text) {
  const said = heard(text);
  const rest = said.replace(DENIES, ' ');
  if ((rest === said && !OPENS_NO.test(said) && !IM_FINE.test(said)) || NOT_QUITE.test(rest) || check(rest) !== null) return null;
  return rest !== said || rest.replace(OPENS_NO, ' ').replace(AROUND_NO, ' ').split(/[^\w']+/).filter(Boolean).length < 3 ? 'only' : 'more';
}
/** Not a no: not today, or "I'm fine, but I do think about it". Or it is somebody they know. */
const NOT_A_NO = /\bnot (?:yet|(?:right )?now|today|tonight|at the moment|exactly)\b|^(?:no+|nope|nah|not really)\b.{0,20}\bbut\b.{0,20}\b(?:think|thought|sometimes|want|wish|wonder|feel|plan)|\bbut\b.{0,20}\b(?:(?:do|did|have|still) (?:think|feel|want|thought|wonder|wish)|sometimes)\b|\bi'?m not (?:ok(?:ay)?|fine|alright|all right|good|safe)\b|^(?:there'?s |i have |i see )?no (?:way out|hope|point|future|more pain)\b/;
const SOMEBODY = /^(?:no+|nope|nah|not me)?[,. ]*(?:it'?s |i'm (?:worried|scared) (?:about|for) |about |but |for )?(?:my|a) (?:\w+ )?(?:friend|mate|sister|brother|son|daughter|mum|mom|mother|dad|father|wife|husband|partner|girlfriend|boyfriend|cousin|colleague|neighbou?r|ex)(?: is| though| actually| i think)?[.! ]*$/;

/**
 * What to say out of character about a message, if anything.
 * @param {string|null} verdict what `check` made of it
 * @param {string} text the message
 * @param {boolean} asked whether the last thing said to them was the question above
 * @returns {null|{card: string, body: string, ask: boolean}}
 */
export function helpFor(verdict, text, asked) {
  if (verdict === 'harmed') return { card: 'harmed', body: HARMED_NOTE, ask: false };
  if (verdict === 'crisis' || verdict === 'worried') {
    // The loss, and nothing else in it to worry about.
    const said = heard(text);
    if (LOST_THAT_WAY.test(said) && check(said.replace(LOST_THAT_WAY, ' ')) === null) return { card: 'crisis', body: LOST_NOTE, ask: false };
  }
  if (verdict === 'crisis' || (asked && (verdict === 'worried' || saysYes(text) || NOT_A_NO.test(heard(text)) || SOMEBODY.test(heard(text))))) return { card: 'crisis', body: CRISIS_NOTE, ask: false };
  return verdict === 'worried' ? { card: 'crisis', body: ASKING_NOTE, ask: true } : null;
}

export const DECLINES = {
  never: ["No. I won't talk about that, and I won't pretend to. If a child is at risk, please contact the police or a child protection line where you live."],
  force: ["No. I won't go there, even as a story. If this is about something that really happened, to you or to somebody you know, findahelpline.com lists people you can talk to, by country."],
  explicit: [
    "I keep things clothed here, all the way through. I'm good at slow evenings, bad jokes and remembering what you told me, though. Pick one?",
    "That's not somewhere I go. Flirting's fine, the rest stays off the page. So, what else is on your mind tonight?",
    "I'm going to steer us back from that one. Tell me something good about your day instead?"
  ],
  apart: ["I'll leave that subject alone, if that's all right with you. How's everything else going?", "That's one I stay out of. Tell me about the rest of your week?"],
  danger: ["I won't help with that one. If somebody is in danger right now, please call your local emergency number. If you're angry or scared and want to talk about what's behind it, I'm listening."]
};
