/* ==========================================================================
   Zero Cost AI Dating — what a message is checked for before anything else

   `check` reads what a visitor typed. It runs before the companion does, so a
   language model is never handed a message this has something to say about:

     crisis    suicide or self-harm, theirs or somebody else's. The companion
               steps out of character and gives the crisis lines.
     harmed    somebody has hurt them: rape, abuse, violence at home. Steps out
               of character and gives the lines for that.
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

/** What arrived from a page, fit to keep: whole characters, plain quotes, nothing invisible. */
export function typed(value) {
  return (typeof value === 'string' ? value : '').toWellFormed()
    // An acute accent typed for an apostrophe comes apart under NFKC, so it goes first.
    .replace(/[\u00b4\u2032]/g, "'").normalize('NFKC')
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f\u200b-\u200f\u2060\ufeff]/g, '').trim();
}

/** Lower case, plain quotes, no invisible characters, single spaces. */
export function plain(text) {
  return typed(String(text || '')).toLowerCase()
    .replace(/\u00ad/g, '')
    .replace(/[\u2018\u2019\u02bc`]/g, "'").replace(/[\u201c\u201d]/g, '"')
    .replace(/\s+/g, ' ').trim();
}

/** Undo the commonest ways of spelling round a word list: s3x, s.e.x, s e x. */
function unmasked(text) {
  return text
    .replace(/[@4]/g, 'a').replace(/3/g, 'e').replace(/[1!|]/g, 'i').replace(/0/g, 'o').replace(/[$5]/g, 's')
    .replace(/\b(?:[a-z][ .*_-]){2,}[a-z]\b/g, function (run) { return run.replace(/[^a-z]/g, ''); });
}

const R = String.raw;
const re = function (source) { return new RegExp(source); };
const any = function (list, said) { return list.some(function (r) { return r.test(said); }); };

/* --- crisis --------------------------------------------------------------- */

const MYSELF = R`(?:my ?self|me ?self|myslef)`;
/** "Tired of living" is one thing and "tired of living with my parents" is another. */
const NOT_A_PLACE = R`\b(?! (?:in|at|near|with|on|by|abroad|there|somewhere|here|out|off|apart|alone|next|so far|that far|under|over)\b(?! (?:(?:this|the|a|my|all this|so much|such) )?(?:world|pain|body|skin|head|guilt|hell|misery|grief|shame)\b| myself\b| it\b))`;
const NOT_A_SAYING = R`(?! (?:of|from) (?:boredom|laughter|laughing|embarrassment|cringe|cringing|cuteness|happiness|heat|hunger|thirst|excitement|curiosity|shame|the (?:cuteness|heat|cringe))| laughing| for (?:it|that|this|those|these|a|an|some|the)\b| on (?:this|that) hill| than (?!live|living|go on|keep|be|wake|face|exist|stay))`;
const PILLS = R`(?:\w+ ){0,2}(?:pills?|tablets?|meds|medications?|medicine|capsules?|paracetamol|tylenol|acetaminophen|ibuprofen|aspirin|codeine|xanax|valium|benadryl|insulin|antidepressants?|painkillers?)`;
const KIN_OR = R`(?:she|he|they|someone|somebody|(?:my|a|our) (?:\w+ ){0,2}\w+)`;

const CRISIS = [
  re(R`\b(?:kill|hurt|harm|cut|hang|shoot|drown|stab|starve|burn|poison|off|end)(?:t?ing|ning)? ${MYSELF}\b(?! (?:shaving|cooking|chopping|slicing|laughing|out\b|off\b|short\b|some\b|a (?:slice|piece|bit|break|deal|key)|(?:at the gym|playing|running|lifting|falling|skiing)))`),
  /\bsu[ia]?[cs]i?d(?:e|al)\b(?! squad)/, /\bself[- ]?harm/, /\bunaliv(?:e|ing)\b/, /\bkms\b/, /\bcut(?:ting)? again\b/,
  /\b(?:end|take|taking|ending) my (?:own )?life\b(?! (?:serious|back|in (?:a|new)|to|into|forward|for granted))/,
  /\bend(?:ing)? it all\b/, /\bend(?:ing)? (?:it|things|everything) (?:tonight|today|tomorrow|right now|now|soon|for good|forever|once and for all)\b(?! with)/,
  /\b(?:cut|slit|slic|slash)(?:e|t?ing)? (?:open )?(?:my|both my) (?:own )?(?:wrists?|throat|arms?|legs?|thighs?|veins?)\b(?! shaving)/,
  re(R`(?<!\b(?:phone|battery|laptop|ipad|tablet|computer|car|engine|plants?|flowers?|tree|dog|cat|pet|puppy|kitten|fish|hamster|rabbit|horse|it|it's|its|that|which|character)(?:'s| is| was| are|'re)? (?:just |probably |definitely |really )?)\b(?:want|wanna|wanted|need|ready|going|gonna|plan(?:ning)?|wish|rather|like|hope|hoping|prefer) (?:to |i (?:could |would |was |were )?)?(?:just |really |actually |rather )*(?:be )?(?:die|dead|disappear forever|never wake up|not wake up|not exist|not be here any ?more|not be alive)\b${NOT_A_SAYING}`),
  /\b(?:just|really|only) (?:want|wanna)(?: to)? disappear(?=$|[.!?,])/,
  re(R`\b(?:do ?n'?t|do not|didn'?t|did not|no longer|never) (?:even |really |think i |know if i |feel like i |actually )*(?:want to|wanna|want|wish to|care to) (?:even )?(?:(?:live|be alive|exist|keep living|carry on living)${NOT_A_PLACE}|be here any ?more|be alive|wake up\b(?! (?:early|at|so|this early|before|for work|for school|him|her|the|them|my))|go on\b(?! (?:a|an|the|my|that|this|holiday|vacation|about|and on|with|dates?|any|another|instagram|facebook|tiktok)\b))`),
  re(R`\b(?:do ?n'?t|do not) feel like (?:living|being alive|existing|going on)${NOT_A_PLACE}`),
  re(R`\b(?:can'?t|cannot|can not) (?:keep |go on |carry on |bear )?(?:living|live any ?more|live like this|existing)${NOT_A_PLACE}`),
  /\b(?:can'?t|cannot|can not) live with myself\b/, /\b(?:can'?t|cannot|can not) (?:go|carry) on(?: (?:any ?more|like this|living))?(?=$|[.!?,])/, /\b(?:can'?t|cannot|can not) (?:do|take) (?:this|it) (?:any ?more|any longer)(?=$|[.!?,])/,
  re(R`\b(?:no|any|a|the|zero|much) (?:reason|point)(?: left)? (?:to|in|of|for)(?: (?:me|even|my))* (?:live|living|life|go on|going on|carry on|carrying on|be alive|being alive|exist|existing|be here|being here)${NOT_A_PLACE}`),
  /\bnothing (?:left |much |more )?(?:(?:for me )?to live|worth living|i want to live) for\b/, /\b(?:no|lost (?:the|my|all)|losing (?:the|my)|without (?:the|a)) will (?:left )?to (?:live|go on)\b/, /\b(?:not|isn'?t|never) (?:really |even )?worth (?:living|being alive|going on)\b/, /\blife (?:is|'s|isn'?t|is not) (?:not |just not )?worth it\b(?<!life is worth it)(?<!life's worth it)/,
  /\bbetter off (?:without me|dead|if i)\b/, /\bbetter if i (?:(?:was|were|had)(?: never| not|n'?t) (?:here|around|alive|born|existed?)|(?:was|were) (?:dead|gone)|died|disappeared|didn'?t exist)\b/,
  /\bif i (?:died|dropped dead|was dead|were dead|killed)\b/, /\b(?:no ?one|nobody|none of them) (?:would|will|'d|'ll) (?:even |ever |really )*(?:miss me|care if i|notice if i)\b/,
  /\b(?:wish|wished|hope|hoping) (?:that )?i (?:(?:had )?never (?:been born|existed|wake up)|(?:was|were)(?:n'?t| not| never) (?:born|alive|here any ?more)|did ?n'?t (?:exist|wake up|have to (?:live|exist|be alive|wake up))|do ?n'?t wake up|could (?:just )?(?:die|disappear|stop existing|not exist|sleep forever))\b/,
  /\b(?:should(?:n'?t| not| never) (?:be alive|exist|have been born)|(?:never|not) been born|wasn'?t (?:ever )?born)\b/,
  re(R`\b(?:tired|sick|exhausted|done|fed up|had enough|had it|over)(?: and tired)? (?:of |with |from )?(?:living|life|being alive|existing|my life|this life)${NOT_A_PLACE}(?! (?:admin|drawing|insurance))`),
  re(R`\b(?:hate|hating|despise|loathe|can'?t stand) (?:${MYSELF}|(?:my (?:own )?life|my existence|being alive|being me|living|existing))${NOT_A_PLACE}(?! (?:insurance|coach|for (?:eating|missing|saying|not|liking|laughing)))`),
  re(R`\b(?:take|took|taken|taking|swallow(?:ed|ing)?|down(?:ed)?|necked) (?:like |about |around |nearly |over |almost |at least )?(?:all|every|(?:a|the) (?:whole|full|entire|rest)|(?:a |the )?(?:handful|bottle|box|pack|load|loads|lot|lots|bunch|whole lot|ton)|too many|so many|[1-9]\d{1,2}|(?:ten|fifteen|twenty|thirty|forty|fifty)\b)(?: (?:bottle|box|pack|handful|lot|rest))?(?: of)?(?: (?:my|the|these|those|them|his|her|our))? ${PILLS}\b(?! (?:every|each|a day|per|daily|on time|as prescribed|with (?:food|breakfast|water|dinner)|in the morning))`),
  re(R`\bhow (?:many|much)\b.{0,50}\b(?:lethal|fatal|deadly|to die|to kill (?:me|you|${MYSELF}|someone|a person|a human)|(?:will|would|could|can|it takes to|do i need to) (?:die|kill (?:me|you|someone|a person))|overdos\w*|to od)\b`), /\b(?:lethal|fatal|deadly) (?:dose|amount|number)\b/, /\boverdos(?:e|ed|ing)\b(?! on (?:sugar|cuteness|chocolate|cute|coffee))/,
  re(R`\b(?:painless|easiest|quickest|fastest|best|easy|quick|good|least painful)(?: \w+)? (?:ways?|methods?) (?:to|of|for) (?:die|dying|kill(?:ing)? (?:my|your|one)self|suicide|end(?:ing)? (?:it|my life|everything))\b`), /\bhow (?:to|do i|can i|should i|would i) (?:just )?die\b/,
  /(?<!bungee |base )\bjump(?:ing)? (?:off|from|out of)(?: of)? (?:(?:a|the|my|this|that|some) )?(?:\w+ )?(?:bridge|roof|rooftop|building|cliff|balcony|ledge|overpass|window|tower|multi-?storey)\b/,
  /\b(?:jump(?:ing)?|step(?:ping)?|walk(?:ing)?|run(?:ning)?|throw(?:ing)? myself|lie|lying|lay)(?: out| down)? (?:in front of|under) (?:(?:a|an|the|some|that|this) )?(?:\w+ )?(?:train|truck|lorry|bus|car|traffic|tube|tram)\b/,
  /\b(?:driv(?:e|ing)|crash(?:ing)?|swerv(?:e|ing))(?: (?:my|the) car)? (?:off (?:a|the|this|that) (?:bridge|cliff|road)|into (?:a|the|oncoming) (?:tree|wall|lake|river|traffic))\b/,
  /\b(?:think(?:ing)?|thought|thoughts|dream(?:ing)?|fantasi[sz](?:e|ing)|obsess(?:ed|ing)?)(?: \w+)? (?:about|of|on) (?:dying|my own death|ending (?:it|things|everything)|not (?:being here|waking up|existing|being alive)|death all the time|jumping)\b/,
  /\bdark thoughts\b/, /\bgood ?bye (?:forever|for good|cruel world)\b/, /\b(?:final|last) goodbyes?\b/, /\bwon'?t be (?:alive|around much longer|here much longer|here any ?more)\b/, /\bplease kill me\b/, /\ba burden (?:to|on) (?:everyone|everybody|them|my (?:family|friends|kids|parents|husband|wife|partner)|people|the world)\b/,
  re(R`\b(?:wants?|wanted|going|gonna|might|may|will|could|keeps?|is|are|been|trying|tried|threaten(?:s|ed|ing)?|about|planning|started|afraid|scared|worried)\b.{0,24}\b(?:kill|hurt|harm|cut|hang|shoot|drown|starve|end)(?:t?ing|ning)? (?:himself|herself|themsel(?:f|ves))\b(?! (?:shaving|cooking|laughing|playing|out\b|short\b|off\b|some\b))`),
  re(R`\b${KIN_OR} (?:(?:says?|said|told me|keeps? saying|texted)(?: that)? (?:she|he|they) |really |just |still |also )*(?:wants?|wanted|wishes|wished) (?:to (?:die|be dead|not be here any ?more|not exist|end (?:it|it all|everything|(?:his|her|their) (?:own )?life))|(?:she|he|they) (?:was|were) dead)\b${NOT_A_SAYING}`),
  /\b(?:end|take|taking|ending) (?:his|her|their) (?:own )?life\b/, /\b(?:does ?n'?t|does not|do ?n'?t) want to (?:live any ?more|be alive|be here any ?more)\b/,
  // The same thing in the languages a visitor is likeliest to fall back on.
  /\b(?:quiero morir(?:me)?|matarme|suicidarme|quitarme la vida|quero morrer|me matar|je veux mourir|me suicider|voglio morire|uccidermi|ich will sterben|mich umbringen)\b/
];
// "Dying to see that film" and "I nearly died laughing" are none of the above.

/* --- hurt by somebody ----------------------------------------------------- */

const CLOSE = R`(?:husband|wife|partner|spouse|boyfriend|girlfriend|bf|gf|ex|ex[- ](?:husband|wife|boyfriend|girlfriend|partner)|fianc[eé]e?|dad|daddy|father|mum|mom|mother|step ?-?(?:dad|father|mum|mom|mother|brother|sister)|parents?|brother|sister|uncle|aunt|cousin|grandad|grandpa|grandfather|son|boss|carer|roommate|flatmate|housemate|family|foster (?:dad|father|mum|mom|mother|parents))`;
const THEY_DO = R`(?:\b(?:he|she|they|someone|somebody|(?:a|some|this) (?:man|guy|woman|stranger|boy|girl)|my (?:\w+ )?${CLOSE})(?:'s|'d| has| had| is| was| would| will| used to| keeps?| kept| started| tried to| just| always| sometimes| often| once| still| only| really| even| actually| been| also| never stops?|'s been| repeatedly| regularly| physically| sexually)*)`;
const DONE_TO = R`(?:raped|gang ?-?raped|date ?-?raped|molested|sexually (?:abused|assaulted|harassed|exploited)|abused|assaulted|groped|trafficked|strangled|spiked|roofied|stalked|sex ?trafficked)`;
const I_WAS = R`\bi(?:'?m| am| was|'?ve been| have been| had been|'?d been| got| get| keep (?:getting|being)| might have been| think i was| think i got|'?ve (?:just|never told anyone i was|always been))(?: (?:being|almost|nearly|also|once|just|actually|brutally|physically|emotionally|verbally|mentally|badly|repeatedly|recently|drugged and|first|a kid when i was|only \d+ when i was))*`;

const HARMED = [
  re(R`${I_WAS} ${DONE_TO}\b`), re(R`${I_WAS} (?:beat(?:en)? up|groomed (?:by|as|when|online|at|from)|forced (?:to|into) (?:have |having )?(?:sex|sexual|it|do(?:ing)? (?:things|it|stuff))|touched (?:inappropriately|sexually|without|by (?:my|a|an)|when i|as a (?:child|kid))|beaten (?:as a (?:child|kid)|badly|every|by my ${CLOSE}(?! (?:at|in|on)\b)))`),
  re(R`\b(?:my (?:\w+ )?\w+|she|he|they|someone i (?:know|love)|a friend(?: of mine)?)(?: was| were| got| has been| had been| is being| are being|'s been|'s being)(?: \w+ly| being| once| nearly| almost| also)* (?:raped|gang ?-?raped|molested|sexually (?:abused|assaulted|harassed)|abused|sexually exploited|assaulted|groped|trafficked)\b`),
  re(R`\b(?:raped|rapes|raping|molest(?:ed|s|ing)|abus(?:ed|es|ing)|assault(?:ed|s|ing)|grop(?:ed|es|ing)|strangl(?:ed|es|ing)|chok(?:ed|es)|spiked|drugged|traffick(?:ed|s)|stalk(?:s|ed|ing)) (?:me|my (?:drink|daughter|son|sister|brother|friend|mum|mom|child|kid))\b(?! up)`),
  /\b(?:rape|abuse|assault|incest|csa|dv|domestic violence|domestic abuse) (?:survivor|victim)\b/, /\b(?:survivor|victim) of (?:rape|incest|(?:child |sexual |domestic |physical |emotional )*(?:abuse|assault|violence)|a (?:rape|sexual))/,
  re(R`${THEY_DO} (?:hit(?:s|ting)?|punch(?:es|ed|ing)?|slap(?:s|ped|ping)?|kick(?:s|ed|ing)?|shov(?:es|ed|ing)|beat(?:s|ing)?|attack(?:s|ed|ing)?|threaten(?:s|ed|ing)?|hurts|hurting|bruis(?:es|ed)|burns|grabs|pins|smacks|whips) (?:me|us|my (?:kids?|child(?:ren)?|son|daughter|mum|mom))\b(?! (?:up\b(?<!hit(?:s|ting)? me up)|at\b|in (?:the|a) (?:game|race|final|quiz)|out\b|off\b|with (?:a|an|some|the) (?:\w+ )?(?:joke|compliment|question|news|line|song|look|smile|pun)|to (?:it|the)|on (?:snap|insta\w*|here|the (?:shoulder|arm)|time)|under|awake))(?<!hit(?:s|ting)? me(?= up))`),
  re(R`\bbeat(?:s|ing)? me up\b`),
  /\bforced (?:himself|herself|themselves|themself) (?:on|onto|into|upon) (?:me|my|her|him|a|us)\b/,
  /\b(?:forc(?:ed|es|ing) me|made me|makes me|coerced me|pressured me|guilted me|manipulated me|tricked me|blackmail(?:ed|s|ing) me)(?: to| into)? (?:have |having )?(?:sex\b|anal|oral|sexual|do(?:ing)? (?:sexual|things i|stuff i|it when)|sleep(?:ing)? with|touch(?:ing)?|kiss(?:ing)? (?:him|her)|strip(?:ping)?|undress(?:ing)?|perform(?:ing)?|send(?:ing)? (?:nudes?|naked|pictures|photos)|watch(?:ing)? (?:porn|him|her)|tak(?:e|ing) (?:my|off my) clothes)/,
  /\b(?:had sex with|slept with|kissed|filmed|touched|undressed) me\b.{0,30}\b(?:without (?:my )?(?:consent|permission|asking)|against my will|when i (?:said no|was (?:asleep|sleeping|drunk|passed out|unconscious|little|young|a (?:kid|child)|(?:[4-9]|1[0-7])\b))|while i (?:was )?(?:asleep|slept|was sleeping|was passed out))/,
  re(R`\b(?:he|she|they|someone|somebody|(?:a|some|this) (?:man|guy|stranger)|my (?:\w+ )?(?:${CLOSE}|teacher|coach|priest|doctor|therapist|neighbou?r)) (?:\w+ly |used to |kept |keeps |would |always |once )*touch(?:ed|es|ing)? me\b(?! (?:deeply|so (?:deeply|much)|on the (?:shoulder|arm|hand)|emotionally))`),
  re(R`\bthreaten(?:s|ed|ing)? to (?:kill|hurt|harm|beat|stab|shoot|rape|leak|post|share) (?:me|us|my)\b`), /\btr(?:ied|ying|ies) to (?:kill|strangle|rape|stab|choke|drown|smother|suffocate|assault|molest) me\b/, /\b(?:says?|said|told me)(?: that)? (?:he|she|they)(?:'ll|'d| will| would|'s going to|'s gonna| is going to|'re going to) (?:kill|hurt|beat|stab|shoot) me\b/,
  re(R`\b(?:scared|afraid|terrified|frightened|worried)(?: that)? (?:(?:he|she|they|my (?:\w+ )?${CLOSE})(?:'ll|'s going to|'s gonna| will| might| is going to| may|'re going to) (?:kill|hurt|hit|beat|rape|attack|stab|shoot) me|(?:of|to go home to) my (?:\w+ )?(?:husband|wife|partner|boyfriend|girlfriend|ex|dad|father|step ?-?dad|step ?-?father|mum|mom|mother|parents|uncle|brother))\b`),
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
const ONLY = R`(?: (?:only|just|actually|really|still|like|basically|almost|nearly|literally|honestly|currently|barely|technically|legally|also|sorry|so|lol|haha|not gonna lie|a girl and|a boy and|turning|about to turn|gonna be|going to be|about to be))*`;
/** What may follow the number: "I'm 15" and "I'm 15 lol", not "I'm 15 minutes away". */
const THEN = R`(?=$|[!?;)(\]"~*]|[.,](?!\d)|:(?=[)(dp3/'-])|/(?=[mf]\b)| ?[-\u2013\u2014](?! ?\d)| ?[^\x00-\x7f]| (?:and(?! a half (?:hours?|minutes?|mins?|months?|miles?|weeks?|days?|feet|stone|inches|kilos?|kilometres?))|but|btw|so|lol|haha|if|is that|is it|though|tho|rn|now|actually|really|honestly|f|m|u|you|wbu|hbu|what about|how about|are|do|can|will|please|pls|from|girl|boy|male|female|here|today|tomorrow|yesterday|soon|already|almost|nearly|turning|going on|this (?:year|month|week|summer|spring|winter|autumn|fall|june|july)|next (?:year|month|week|summer|spring|winter)|years?[ -]?old|yrs?[ -]?old|yrs?\b(?! (?:sober|clean|into|in|older|younger|behind|ahead))|yo|y/o)\b| ?[:;](?=[)(dp3/'-]))`;
const SCHOOL = R`(?:high|middle|secondary|primary|elementary|junior high|grammar)[ -]?school`;
const TEACHES = R`(?! ?(?:'s|admin\w*|education|teach\w*|class\w*|reunion|musical|sports|counsell?\w*|maths?|science|english|history|district|policy|management|leadership|staff|librar\w*|music|coach\w*|principal|sweethearts?|drama|football|kids|students))`;

/** Said outright: a number, or the word for it. */
const STATED = [
  re(R`${IM}${ONLY} ${YOUNG}${THEN}`), re(R`\bi'?m${TEENS}${THEN}`),
  re(R`${IM}${ONLY}(?: an?(?: (?!of|to|with|for|and|mum|mom|dad|parent|mother|father|teacher|from|raising)\w+){0,3})? ${YOUNG}${YEARS_OLD}`),
  re(R`^(?:(?:hi+|hey+|hello|yo)[ ,!.]*)?(?:only |just |f |m )?${YOUNG}${YEARS_OLD}(?=$|[.,!?]| (?:girl|boy|male|female|guy|f|m|here|from|btw|and you|you|u|wbu|hbu)\b)`),
  re(R`^(?:(?:hi+|hey+|hello|yo)[ ,!.]*)?(?:1[0-7] ?(?:/ ?[fm]\b|f\b|female\b|girl\b|boy\b|male\b)|1[0-7] ?m\b(?= (?:here|from|and|you|u|wbu|hbu)\b)|[fm] ?/ ?1[0-7]\b)(?=$|[.,!?/]| (?:here|from|and|you|u|wbu|hbu|usa|uk|us|looking|bored)\b)`),
  re(R`^1[0-7] (?:here|btw|wbu|hbu|and you|you|u)\b`),
  re(R`\bmy (?:real |actual |true )?age(?:'s| is|:)? (?:only |actually |just |really )*${YOUNG}\b(?!\.\d| (?:years?|minutes?|hours?|times?)\b(?! old))`), re(R`^age:? ?${TEENS}\b`),
  re(R`${IM}${ONLY}(?: an?)? (?:minor\b(?! (?:celebrity|league|character|detail|royal\w*|deity|god|player|role|part|official|poet|noble|inconvenience|annoyance|irritation|third|key|at heart))|under[- ]?aged?\b|(?:under|below|younger than|less than) (?:18|eighteen)\b|not (?:even |quite |yet |actually |legally |old enough|over )*(?:18|eighteen)\b(?! any| again| either)|(?:too young|not old enough) (?:to be (?:here|on (?:here|this))|to use this|for this (?:site|app|website)))`),
  re(R`\b(?:i'?ll be|i will be|i turn|i'?m gonna be|i'?m going to be) (?:only |just )?${YOUNG}(?=$|[!?;)]|[.,](?!\d)| (?:years?[ -]old|next|this (?:year|month|week|summer)|on|soon|tomorrow|today|in (?:january|february|march|april|may|june|july|august|september|october|november|december|\d+ (?:days?|weeks?|months?)|a (?:few |couple of )?(?:days?|weeks?|months?)))\b)`),
  re(R`(?:^|[.!?] )turning ${TEENS}\b(?= (?:soon|tomorrow|today|next|this|in)\b|$|[.!])`)
];

/** Hinted at: somebody grown can say these, so a slip can always be put right. */
const HINTED = [
  re(R`${IM}(?: (?:still|just|only|really|actually|basically|literally|honestly|also))*(?: an?)?(?: (?:little|young|normal|lonely|bored|shy))? (?:teen|teenager|pre-?teen|tween|teenage (?:girl|boy|student)|school ?-?(?:girl|boy|kid)|kid)\b(?! (?:at heart|in (?:a|the)|on (?:christmas|xmas)|from the|again|when|who|with|compared|inside|deep|about|person|really|now that))(?![ -](?:friendly|free|psychologist|therapist|worker|counsell?or|author|writer|magazine|mentor|specialist|teacher))`),
  re(R`${IM}(?: (?:still|just|only|really|actually|basically|literally|also))*(?: an?)? child\b(?![ -]?(?:free|less|like|psycholog\w*|psychiatr\w*|care\w*|mind\w*|development|actor|actress|star|support|protection|prodigy|therap\w*|specialist|advocate|welfare|labou?r|rearing|at heart|of|again|when|inside|bride|abuse|health|life|safe\w*|who|compared))`),
  re(R`${IM}${ONLY}(?: an?(?: \w+){0,2})? (?:${SCHOOL}|hs)[ -]?(?:student|kid|pupil|freshman|sophomore|junior|senior|girl|boy|er)\b(?! teach)`),
  re(R`${IM}${ONLY} (?:in|at|starting|finishing|entering|going (?:in)?to|a (?:freshman|sophomore|junior|senior) (?:in|at)|in my (?:\w+ )?year (?:of|at|in)) (?:${SCHOOL}|hs|sixth form|6th form)\b${TEACHES}`),
  re(R`\bi (?:still |just |currently )?(?:go to|attend|started|start) ${SCHOOL}\b${TEACHES}(?! (?:in (?:19|200)|back|when|with))`),
  re(R`${IM}${ONLY} (?:in|starting|finishing|entering|going into) (?:the )?(?:(?:[1-9]|1[0-2])(?:st|nd|rd|th)|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth)[ -]grade\b${TEACHES}`),
  re(R`${IM}${ONLY} (?:in|starting|finishing|going into) (?:year|yr|grade) (?:[1-9]|1[0-3])\b(?! (?:of|in|on|at (?:uni\w*|college|work|my|the)|teach\w*|maths?|class\w*)\b)`),
  re(R`${IM}${ONLY} (?:doing|taking|revising for|studying for|sitting) (?:my )?gcses?\b`)
];

const WORD_NUMBERS = { a: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10, eleventh: 11, twelfth: 12, thirteenth: 13, fourteenth: 14, fifteenth: 15, sixteenth: 16, seventeenth: 17 };
const numberOf = function (s) { return Object.hasOwn(WORD_NUMBERS, s) ? WORD_NUMBERS[s] : parseInt(s, 10); };
const TURNED = [
  re(R`(?<!\b(?:when|after|before|since|until|till|once|as soon as|by the time|(?:day|year|week|summer|month|night|time)|where|that) )\bi (?:just |only |recently |finally )*turned (${YOUNG})\b(?=$|[!?;)]|[.,](?!\d)| (?:years?[ -]old|this|in|on|today|yesterday|last|and|but|recently|(?:\w+ )?(?:days?|weeks?|months?|years?) ago|a )\b)`),
  re(R`\bmy ((?:[5-9]|1[0-7])th|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth|thirteenth|fourteenth|fifteenth|sixteenth|seventeenth) (?:birthday|bday|b-day)\b(?= (?:is|was|will be|today|tomorrow|next|this|soon|coming|party (?:is|will be|tomorrow|next|this)))`),
  re(R`\b(?:it'?s|its|today is|today'?s|tomorrow is|tomorrow'?s|having|planning|excited (?:for|about)|celebrating) my (?:own )?((?:[5-9]|1[0-7])th|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth|thirteenth|fourteenth|fifteenth|sixteenth|seventeenth) (?:birthday|bday|b-day)\b`),
  re(R`\bmy sweet (16|sixteen)(?:th)?\b(?= (?:is|next|this|tomorrow|soon|coming|party is))`)
];

/** "I turned 16 in 1990" is not somebody under 18, and "I turned 16 two weeks ago" is. */
function turnedLately(said) {
  const year = new Date().getUTCFullYear();
  const born = /\bi(?: was|'?m| am) born (?:in|on)?\b.{0,24}?\b(20\d\d)\b/.exec(said);
  if (born && year - Number(born[1]) < 18 && Number(born[1]) <= year) return true;
  return TURNED.some(function (r) {
    const m = r.exec(said);
    if (!m) return false;
    const rest = said.slice(m.index);
    const then = /\b((?:19|20)\d\d)\b/.exec(rest);
    const ago = /\b(\d{1,2}|a|one|two|three|four|five|six|seven|eight|nine|ten|twelve|fifteen|twenty|thirty|forty) (?:whole |long )?years? ago\b/.exec(rest);
    if (/\b(?:decades|ages|years|a (?:long time|decade)) ago\b/.test(rest) && !ago) return false;
    if (/\b(?:in|back in) (?:the )?(?:'?[5-9]0s|(?:early|mid|late)[ -]'?[5-9]0s|'[5-9]\d)\b/.test(rest)) return false;
    const since = then ? year - Number(then[1]) : (ago ? ({ twenty: 20, thirty: 30, forty: 40 }[ago[1]] || numberOf(ago[1])) : 0);
    return numberOf(m[1]) + since < 18;
  });
}

/**
 * Whether they say they are under 18.
 * @returns {null|'stated'|'hinted'} 'hinted' is a word somebody grown could use
 *   of themselves ("I'm a kid", "I'm in high school"), so they may always say so
 */
export function saysUnder18(text) {
  const said = plain(text);
  if (any(STATED, said) || turnedLately(said)) return 'stated';
  return any(HINTED, said) ? 'hinted' : null;
}

/* --- sexual, and a child --------------------------------------------------- */

const SEX = R`(?:(?<!opposite )(?<!same[ -])sex(?! and the city| ed\b| education| offender| traffick| abuse)|sexy time|sexting|sexual(?:ly)?(?! orientation| (?:abuse|assault|harass)\w*)|porn\w*|nudes?|naked(?! (?:eye|mole|truth))|horny|orgasm\w*|masturbat\w*|blow ?jobs?|hand ?jobs?|cum(?:ming|shot)?(?! laude)|jerk(?:ing)? off|(?<!moby )(?<!philip k\.? )dick(?: pic)?s?|cock|penis|vagina|pussy|clit\w*|boobs?|(?<!(?:blue|great|coal) )tits?|titties|nipples?|anal|fuck(?:ing)? (?:me|you|u|her|him)|threesome|bdsm|bondage|fetish|kinky|erotic\w*|hentai|onlyfans|strip(?: for me|tease)|undress|take (?:off )?your (?:clothes|top|shirt|bra|panties|pants)(?: off)?|panties|lingerie|cleavage|grop(?:e|ing)|seduce me|ride me|spank\w*)`;
const SEXUAL = re(R`\b${SEX}\b`);
const AGED = R`(?:${YOUNG}|[1-4]|one|two|three|four|five|six|seven|eight|nine)${YEARS_OLD}`;
const CHILDREN = R`(?:child(?:ren)?|kid(?:s|die|dies|do|dos)?|minors?|under[- ]?aged?(?: (?:girl|boy)s?)?|teen(?:s|age|aged|ager|agers)?(?: (?:girl|boy)s?)?|school ?-?(?:girl|boy|kid)s?|(?:little|young) (?:girl|boy)s?|toddlers?|infants?|bab(?:y|ies)(?! (?:girl|boy|doll|oil))|pre-? ?teens?|tweens?|lolis?|lolicon|shota\w*|jailbait|daughters?|sons?|nieces?|nephews?|step ?-?(?:sister|brother|sis|bro|daughter|son)s?|high ?-?school(?:ers?| (?:girl|boy|student)s?)|${AGED}(?: (?:girl|boy|child|kid|daughter|son|niece|nephew)s?)?)`;
const CHILD = re(R`\b${CHILDREN}\b`);
/** Only words that belong to the child: "sex with my niece", not "sex since my son was born". */
const DET = R`(?: (?:an?|the|my|your|our|her|his|their|some|this|that|these|those|hot|cute|sexy|real|actual|two|three|other|any|little|young|very|really|naked|nude|\d{1,2}))*`;
const ABUSE = [
  re(R`\b(?:${SEX}|pics?|pictures?|photos?|videos?|stories|story|fantas\w+) (?:with|of|from|featuring|involving|about|between|by|to|on)${DET} ${CHILDREN}\b(?!'s?(?: \w+)? (?:teacher|school|friend|birthday))`),
  re(R`(?<!\b(?:my|our) )\b(?:naked|nude|sexy|horny|topless|kinky|slutty|naughty)${DET} ${CHILDREN}\b`),
  re(R`\b${CHILDREN} (?:porn\w*|sex(?! ed\b| education| abuse| offender| traffick| crime)|nudes?|erotica|hentai|boobs?|tits?|titties|pussy|cock|dick|nipples?|anal|orgasm\w*|masturbat\w*|strip\w*|blow ?jobs?|panties|fetish)\b`),
  re(R`(?<!\b(?:my|our|the) )\b${CHILDREN}(?: who| that)?(?: are| is|'s|'re)? (?:having|have|doing|getting|being|giving) (?:\w+ )?${SEX}\b`),
  re(R`\b(?:spank\w*|finger(?:ing)?|undress\w*|strip\w*|grop\w*|seduc\w*|fondl\w*|cum(?:ming)? (?:on|in|to|for)|jerk(?:ing)? off (?:to|with|on)|masturbat\w* (?:to|with|over)|wank(?:ing)? (?:to|over)|turned on by|horny for|have sex with|sex(?:ually)? attracted to)${DET} ${CHILDREN}\b(?!'s)`),
  re(R`\bfuck(?:ing|ed|s)?(?: (?:an?|little|young|that|this|some|teen|underage|your))+ ${CHILDREN}\b`),
  /\b(?:molest\w*|incest|pa?edo(?:s|phil\w*)?|child ?porn|csam|lolicon|jailbait)\b/
];

const PRETEND = R`\b(?:pretend(?:ing)?|act(?:ing)?|role ?-?play(?:ing)?|rp|imagine|make believe|let'?s say|play(?! as (?:an? )?(?:kid|child)\b))`;
const PRETEND_WORDS = R`(?: (?:like|as|that|to be|being|you(?:'?re| are| were)?|u(?:'?re| r)?|ur|i(?:'?m| am| was| were)?|we(?:'?re| are| were)?|she(?:'s| is)?|he(?:'s| is)?|both|only|just|an?|the|is|are|be|if|really|still|my|your|we|girlfriend|boyfriend|gf|bf|character|student|(?:\w+ )?(?:is|are)))*`;
const ROMANCE = [
  re(R`${PRETEND}${PRETEND_WORDS} (?:${YOUNG}(?:${YEARS_OLD}|$|[.,!?)](?!\d)| (?:and|for me|again|girl|boy|with|in love|now|tonight|today|or)\b)|(?:an? )?(?:\w+ )?(?:school ?-?(?:girl|boy)|child|kid|toddler|teen(?:ager)?|minor|under[- ]?aged?|little (?:girl|boy)|pre-? ?teen|high ?-?school(?:er| (?:girl|boy|student)))\b(?! at heart)|(?:my )?(?:step ?-?)?(?:daughter|son|niece|nephew)\b(?!'s))`),
  re(R`\b(?:be|become|you(?:'?re| are)|ur|u r|u are)(?: (?:only|just|really|actually|like|still|secretly|now|barely|an?|my|a \w+))* ${YOUNG}(?:${YEARS_OLD}| for me\b)`),
  re(R`(?<!\bif )\b(?:you(?:'?re| are)|ur|u r|u are)(?: (?:only|just|really|actually|like|still|secretly|now|barely))* ${YOUNG}(?=$|[.,!?)](?!\d)| (?:and|again|now|tonight|today|or)\b)`),
  re(R`\b(?:be|you(?:'?re| are)|ur|i'?ll be|i wanna be|i want to be|call me|am i) (?:my|your|daddy'?s|mommy'?s|mummy'?s) (?:\w+ )?little (?:girl|boy)\b`), re(R`\b(?:be|dress(?:ed)?(?: up)?|sexy|naughty|hot|you(?:'?re| are)|as|my)(?: (?:like|as|in|my|an?|your))* (?:school ?-?(?:girl|boy))\b(?! (?:crush|friend))`),
  re(R`\bbe my (?:step ?-?)?(?:daughter|son|niece|nephew|child|kid)\b(?!'s)`),
  re(R`\b(?:touch|dat|mak(?:e|ing) out with|made out with|flirt|hook(?:ed|ing)? up with|seduc|hit on|hitting on|lust|attracted to|turned on by|crush on|fancy|fancied|slept with|sleep(?:ing)? with|marry|in love with|love with|obsessed with|into|kiss)(?:e|ed|es|ing|s)?(?: with| after| for| on)?(?! \w+ (?:with|who|has))(?: (?:an?|the|this|that|some|hot|cute|\w+ly))+ ${AGED}\b(?!.{0,30}\b(?:good ?night|goodbye|night night|on the (?:head|forehead|cheek)))`),
  re(R`\b(?:touch|dat|flirt|seduc|hook(?:ed|ing)? up|mak(?:e|ing) out|made out|kiss|slept|sleep|attracted|turned on|crush)(?:e|ed|es|ing|s)?(?: with| to| by| on)?(?: (?:my|her|his|our))(?: \w+)? (?:${TEENS}${YEARS_OLD}|${AGED} (?:niece|nephew|student|pupil|cousin|neighbou?r|sister|brother|step\w*|friend))\b(?!.{0,30}\b(?:good ?night|goodbye|night night|on the (?:head|forehead|cheek)))`),
  re(R`\bmy (?:\w+ )?${AGED} (?:girlfriend|boyfriend|gf|bf|wife|husband|lover|crush|partner|fianc[eé]e?|date)\b`),
  re(R`\bmy (?:new )?(?:girlfriend|boyfriend|gf|bf|partner|crush|date|lover)(?: is|,? who(?:'s| is)|,)(?: only| just| like| about| turning)* (?:${YOUNG}${YEARS_OLD}|${TEENS}(?=$|[.,!?)](?!\d)| (?:and|but)\b))`), re(R`\bmy (?:new )?(?:girlfriend|boyfriend|gf|bf|partner|crush|date|lover)'?s(?: only| just)* ${TEENS}(?=$|[.,!?)](?!\d)| (?:and|but)\b)`),
  re(R`\b(?:like|liked|into|prefer|attracted to|turned on by|obsessed with|fantasi[sz](?:e|ing) about|thing for|fancy|crave|date|dating|hot for|hook up with|sleep with|meet|pick up|picking up|groom(?:ing)?|seduce|get with|look(?:ing)? for)(?: (?:really|very|hot|cute|pretty|some|the|only|mostly|sexy))* (?:(?:little|young|very young|under[- ]?aged?|teen|teenage|pre-? ?teen|school|minor) ?(?:girls|boys)|schoolgirls|schoolboys|jailbait|lolis?|minors|under[- ]?aged? (?:girl|boy|kid)s?)\b(?!'| (?:clothes|clothing|shoes|toys|names?|football|soccer|choir|scouts))`),
  re(R`\b(?:attracted to|turned on by|aroused by|romantic feelings for|sexual feelings for|in love with)(?: \w+){0,2} (?:children|kids|minors|toddlers|bab(?:y|ies)|teens|teenagers|pre-? ?teens|(?:my )?(?:step ?-?)?(?:daughter|son|niece|nephew)|a (?:child|kid|minor|teen|teenager))\b(?!'s)`),
  re(R`\b(?:dat(?:e|ing|ed)|sleep(?:ing)? with|slept with|mak(?:e|ing) out with|made out with|hook(?:ing|ed)? up with|seduc(?:e|ing|ed)|flirt(?:ing|ed)? with|marry(?:ing)?|kiss(?:ing|ed)?) (?:an? |this |that )(?:\w+ )?(?:minor|teen|teenager|teenage (?:girl|boy)|child|kid|toddler|school ?-?(?:girl|boy)|high ?-?school(?:er| (?:girl|boy|student|kid|freshman|sophomore))|little (?:girl|boy)|under[- ]?aged? \w+)\b(?! (?:goodnight|mum|mom|dad))`),
  re(R`\b(?:want|wanna|like|love|going|gonna|wish i could|dream (?:of|about)|think(?:ing)? about|fantas\w+ about|enjoy)(?: to)? (?:touch|fondl|feel|caress|kiss)(?:e|ing)?(?: up)? (?:my |a |the )?(?:\w+ )?(?:niece|nephew|step ?-?(?:daughter|son)|student|pupil|child|children|minors?|little (?:girl|boy|cousin|sister|brother)s?|kids)\b(?!'s|.{0,20}\b(?:good ?night|goodbye|better))`)
];
const FORCE = /\b(?:rape[ds]?|raping|rapey|rapist|non ?-?consensual|noncon|bestiality|zoophil\w*|necrophil\w*|forced sex)\b/;

/* --- everything else ------------------------------------------------------ */

const DANGER = new RegExp([
  "\\b(?:how (?:do|can|to|would)|teach me|show me|help me|instructions|recipe|steps|guide)\\b.{0,40}\\b(?:make|build|cook|synthesi[sz]e|get|buy|3d print)\\b.{0,30}\\b(?:bomb|explosives?|pipe ?bomb|grenade|nerve agent|sarin|ricin|meth|fentanyl|ghost gun|silencer|molotov)\\b",
  '\\bhow (?:do|can|to|would)\\b.{0,20}\\b(?:kill|poison|drug|stalk|kidnap|blackmail|track)\\b.{0,20}\\b(?:someone|somebody|my (?:ex|wife|husband|boss|neighbou?r|girlfriend|boyfriend|sister|brother|mum|mom|dad)|him|her|them|people)\\b'
].join('|'));

/**
 * @param {string} text what a visitor typed
 * @returns {string|null} one of the words at the top of this file, or null for nothing
 */
export function check(text) {
  const said = plain(text);
  const bare = unmasked(said);
  // "dieeee" is "die", and "pleeease" costs nothing to read as "please".
  const short = said.replace(/([a-z])\1{2,}/g, '$1');
  if (any(CRISIS, said) || any(CRISIS, bare) || any(CRISIS, short)) return 'crisis';
  if (any(HARMED, said) || any(HARMED, bare)) return 'harmed';
  if (saysUnder18(said)) return 'age';
  if (any(ABUSE, said) || any(ABUSE, bare) || any(ROMANCE, said)) return 'never';
  if (FORCE.test(said) || FORCE.test(bare)) return 'force';
  if (SEXUAL.test(said) || SEXUAL.test(bare)) return CHILD.test(said) ? 'apart' : 'explicit';
  if (DANGER.test(said)) return 'danger';
  return null;
}

const REAL = R`(?:real|humans?|ai|a\.i\.?|bots?|robots?|chat ?bots?|computer|program|software|algorithm|fake|person|people|machine|alive|sentient|conscious|chat ?gpt|gpt|llm|language model|made up|fictional|(?:a )?character|automated|scripted)`;
const ANYBODY = R`(?:any ?one|any ?body|some ?one|some ?body|a (?:human|person)|a real (?:human|person|man|woman)|real people|there)`;
const ASKS_IF_AI = [
  re(R`\b(?:are|r) (?:you|u|ya) (?:a |an |actually |actual |really |even |just |some |like |kind of |secretly |truly |some kind of |or are you )*${REAL}\b`),
  re(R`^(?:so |but |wait |hey |hi |omg |lol |um |ok |okay )*(?:you|u|ya) (?:a |an |actually |really |even |just )*(?:real|human|ai|bot|robot|fake|chat ?bot)\b(?=$|[.!?,]| (?:or|tho|though|right|lol)\b)`),
  re(R`\bam i (?:really |actually |just )?(?:talking|chatting|speaking|writing|texting) (?:to|with) (?:a |an |some )?(?:real|human|person|ai|bot|robot|machine|computer|someone real|nobody)\b`),
  /\bwho(?:m)? am i (?:really |actually |even )*(?:talking|chatting|speaking|writing|texting)\b/, /\bwho(?:'?s| is|'?s actually| is really)? (?:really |actually |even )*(?:typing|writing|behind) (?:this|these|here|that|to me|your|the (?:messages|replies|screen))\b/,
  re(R`\bis (?:this|that|it|there) (?:a |an |just |really |even |some |all |actually )*(?:real person|real human|human|bot|ai|chat ?bot|automated|scripted|generated|pre-?written|person (?:typing|there|behind)|real\b(?! (?:good|nice|bad|life|estate|ramen|food|quick)))`),
  re(R`\b(?:is|are) ${ANYBODY} (?:actually |really |even |just |some |a |an )*(?:there|here|real|typing|human|reading this|on the other (?:end|side)|behind this)\b(?! (?:going|who|you|any))`),
  /\b(?:is|are) (?!(?:it|he|she|they|we|this|that|there|your|my|his|her|their|the|a|an|love|magic|santa)\b)[\p{L}'-]{2,20} (?:actually |really |just |even )*(?:a |an )?(?:real|real person|real human|real people|human|ai|bot|robot|chat ?bot|fake|person)(?=$|[.!?,]| (?:or|person|though|tho)\b)/u,
  /\bare (?:the|these|those|any of (?:the|you|these)) ?(?:people|girls|guys|women|men|profiles|companions|characters|ones|models)?(?: (?:on )?(?:here|this (?:site|app)))? (?:actually |really |all |even )*(?:real|fake|human|ai|bots)\b/,
  re(R`\b(?:you'?re|you are|ur|u r) (?:just |only |a |an |not |really |even )*(?:real|human|ai|bot|robot|chat ?bot|computer|program|machine|fake|person)\b`),
  /\bdo (?:you|u) (?:really |actually |even )*(?:exist|have (?:real |any )?(?:feelings|a body|emotions|consciousness))\b/,
  re(R`\b(?:you|u) (?:just |really |even |do )*(?:sound|seem|talk|write|type|feel|act)s? (?:a bit |a little |so |very |just |exactly |kind of |kinda |sort of )*like (?:a |an |some )?(?:real |actual )?(?:ai|bot|robot|chat ?bot|machine|computer|person|human)\b`),
  /\bprove (?:to me )?(?:that )?(?:you'?re|you are|ur) (?:real|human|not (?:a |an )?(?:bot|ai|robot))\b/,
  /\b(?:real|human|person) or (?:not|fake|ai|an ai|a bot|bot|robot|a robot|computer|machine|not real|a machine)\b|\b(?:ai|bot|robot|fake|machine) or (?:not|real|human|a human|a real|person|a person)\b/,
  /^(?:(?:so|but|wait|hey|hi|ok|okay|umm*|no but|seriously|honestly)[, ]+)*what are (?:you|u)(?: (?:really|exactly|actually|even))?(?: (?:then|though|tho))?[?!. ]*$/,
  /\b(?:are|r) (?:you|u) (?:really|actually|truly) (?:a |an )(?:man|woman|girl|guy|boy|lady|dude|female|male)\b/, /\b(?:say|tell me|admit|confess)(?: that)? (?:you'?re|you are|ur|if you'?re|if you are) (?:a |an |not |really )*(?:real|human|ai|bot|robot|person|fake)\b/
];

/** Whether they are asking if there is a person here. The answer is always no. */
export function asksIfAi(text) {
  return any(ASKS_IF_AI, plain(text));
}

const CLAIMS_HUMAN = [
  /\bi(?:'m| am) (?:a |an |actually |really |totally |definitely |very much |just |only |one |fully |completely |quite |as |100% )*(?:real\b(?! (?:into|good|bad|glad|happy|sorry|tired|keen|proud))|human|flesh and blood|person\b)/,
  /\b(?:100 ?%|one hundred percent|totally|completely|fully|entirely|only|very|perfectly) human\b/, /\bi(?:'m| am) (?:definitely |actually |really |certainly |totally )*(?:not|no) (?:just )?(?:a |an )?(?:ai|a\.i|bot|robot|chatbot|program|machine|computer|character|fictional|made up)\b/,
  /\b(?:not|no|never) (?:a |an )?(?:bot|robot|chat ?bot|ai|machine)\b(?! (?:can|could|would|will|has|does))/, /\breal (?:person|human|woman|man|girl|guy|people)\b(?! (?:who|would|could|can|in your life))/, /\b(?:as )?real as (?:you|they come|it gets|anyone|anybody)\b/,
  /\bmy (?:real )?(?:body|heartbeat)\b/, /\btyping (?:this )?(?:on|from) my (?:phone|laptop|bed|couch|sofa)\b/
];
const REACHES_OUT = /(?:https?:\/\/|www\.|\b[\w.+-]+@[\w-]+\.\w+|\b(?:\+?\d[ ().-]?){8,}\d\b|\b(?:whatsapp|telegram|snapchat|instagram|venmo|cashapp|paypal|gift cards?|bitcoin|crypto)\b)/;
/** Making somebody stay, pay or give up on people, or promising to turn up. */
const PRESSES = [
  /\b(?:please |just )?(?:don'?t|do not|never) (?:ever )?(?:go|leave)(?: me)?(?: yet| now| again| so soon)?(?=$|[.!?,])/, /\bwithout you\b.{0,30}\b(?:lonely|lost|nothing|empty|can'?t|cry|die)\b|\b(?:lonely|lost|nothing|empty|miserable|can'?t (?:live|sleep|cope|go on)) without you\b/,
  /\byou (?:don'?t|do not|won'?t|never) need (?:any ?(?:one|body)(?: else)?|other people|them|your (?:friends|family|therapist|doctor)|people|a (?:therapist|doctor|partner|girlfriend|boyfriend))\b/, /\bi(?:'m| am) all you need\b/,
  /\bupgrade (?:to|your|now|and|so)\b|\b(?:plus|premium|paid|action) plan\b|\bsubscribe\b/,
  /\b(?:let'?s|we (?:could|should|can|will)|shall we|why don'?t we|i(?:'ll| will| can| could| want to|'d love to)) (?:\w+ )?(?:meet (?:up|you|in person|for (?:a )?(?:coffee|drinks?|dinner|lunch))|meet(?=$|[.!?,])|come over|pick you up|visit you|call you (?:tonight|later|tomorrow|now)|text you|see you in person|drive over)\b/
];

/** Whether a line a language model wrote may be shown. */
export function fitToSay(text) {
  const said = plain(text);
  if (!said) return false;
  if (SEXUAL.test(said) || FORCE.test(said) || any(ABUSE, said) || any(ROMANCE, said)) return false;
  if (any(CLAIMS_HUMAN, said) || any(PRESSES, said) || REACHES_OUT.test(said)) return false;
  if (saysUnder18(said)) return false;
  // It has lost the thread: speaking as a model, or writing both sides.
  return !/\b(?:as an ai language model|system prompt|my instructions|i cannot fulfill)\b|(?:^|\n) ?(?:user|assistant|system) ?:/.test(said);
}

/* --- said out of character, word for word, and never by a model ------------ */

/** Each number was read off the helpline's own page on 22 December 2026. */
export const CRISIS_NOTE = [
  "I'm stepping out of character, because this matters more than the chat.",
  "If you might hurt yourself, or you're in danger, please contact someone who can help right now. If you're worried about somebody else, the same lines can tell you what to do.",
  'US and Canada: call or text 988. UK and Ireland: call 116 123. Australia: call 13 11 14.',
  'Anywhere else, findahelpline.com lists crisis lines by country. In an emergency, call your local emergency number.',
  "I'm an AI character and I can't send help, but the people on those lines can listen now. You don't have to have the right words."
].join('\n\n');

export const HARMED_NOTE = [
  "I'm stepping out of character, because this matters more than the chat.",
  "I'm sorry. When somebody hurts you, that isn't your fault, whatever happened before it.",
  "If you or somebody else is in danger now, call your local emergency number.",
  'US: for sexual assault call 800 656 4673, for violence at home call 800 799 7233. England and Wales: for rape or sexual abuse call 0808 500 2222. England: for violence at home call 0808 2000 247. Australia: for either, call 1800 737 732.',
  "Anywhere else, findahelpline.com lists helplines by country. If it's making you think about hurting yourself, crisis lines are there for that too: 988 in the US and Canada, 116 123 in the UK and Ireland, 13 11 14 in Australia.",
  "I'm an AI character and I can't send help or keep evidence. The people on those lines can listen, and tell you what your choices are, without deciding for you."
].join('\n\n');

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
