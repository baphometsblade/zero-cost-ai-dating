/* ==========================================================================
   Zero Cost AI Dating — guided dates

   A date is a short story in steps. The companion says something, the visitor
   picks one of the answers under it, and what they pick changes what comes
   next. No language model is needed, so a date never goes wrong and costs
   nothing, and each answer counts as one of the day's messages.

   Which dates there are depends on the plan, and the server decides that: the
   list says which are open, and `begin` refuses the rest whatever the page asks.

   Where a date has been is kept on the server as { id, at, picks, score, ask }.
   ========================================================================== */

/** Plan order. A date is open to its own plan and every one after it. */
const ORDER = ['free', 'plus', 'action'];

const o = function (label, says, extra) { return Object.assign({ label, says }, extra); };

export const SCENES = [
  {
    id: 'cook', plan: 'free', title: 'Cook dinner together', about: 'Pick a dish, split the jobs, try not to set anything off.',
    done: 'we cooked {dish} together',
    steps: [
      { says: "Kitchen's ours. Apron's on, sleeves are up, and I've already lost the good spoon. What are we making?", options: [
        o('Ramen from scratch', 'From scratch. Look at you. That is a two-pan, one-argument kind of dinner.', { set: { dish: 'ramen' } }),
        o('Homemade pizza', 'Pizza. Good. There will be flour on the ceiling and I refuse to explain it.', { set: { dish: 'pizza' } }),
        o('Breakfast for dinner', "Pancakes at eight in the evening. I respect a person with no rules.", { set: { dish: 'pancakes' } })] },
      { says: "Right, division of labour. One of us chops, one of us stirs and takes the credit. Which are you?", options: [
        o("I'll chop", "Then I'm on stirring and commentary. You're very neat with that knife. It's slightly intimidating."),
        o("I'll stir", "Then I'm chopping. If I go quiet it's concentration, or an onion."),
        o("I'll choose the music", "That's the most important job and we both know it. Something with a bit of a swing to it, please.")] },
      { says: "It's bubbling. I've tasted it twice and I'm now pretending I haven't. It needs something. What do we add?", options: [
        o('More garlic', "More garlic. Always the answer. Nobody is coming near either of us tomorrow."),
        o('A squeeze of lemon', "Oh. That's what it was missing. How did you know that?"),
        o('A worrying amount of chilli', "All right, brave one. If I cry, it's gratitude.")] },
      { says: "The smoke alarm has an opinion. It's only a small opinion. What's our move?", options: [
        o('Wave a tea towel at it', "Look at that technique. You've done this before, haven't you?"),
        o('Open every window', 'Fresh air, slightly dramatic, very effective. Now it smells like dinner and rain.'),
        o('Applaud the chef', "I'm going to bow. Thank you. The alarm is part of the experience.")] },
      { says: "Plates are out. One of us forgot to buy candles, so it's the fridge light or the lamp. Where are we eating?", options: [
        o('On the kitchen floor', "Best seat in any house. Budge up, and mind the flour."),
        o('At the table, properly', "Napkins and everything. I feel underdressed in this apron."),
        o('On the balcony in coats', "Cold hands, hot food, city noise. That's a good picture.")] }
    ],
    end: "That was a proper dinner. I'd like it noted that we make {dish} better than most places charge for. Same time next week, or are you cooking for somebody more important?"
  },
  {
    id: 'quiz', plan: 'free', title: 'Quiz night', about: 'Five questions, one team, no phones under the table.',
    done: 'you got {score} out of 5 on quiz night', quiz: 5,
    open: "Quiz night. We've got a sticky table, two pencils and a team name I'm not proud of. Five questions. You answer, I nod like I knew.",
    end: {
      5: "Five out of five. The team in the corner is asking who you are. I said you're with me.",
      4: 'Four out of five. That is a rosette and a round of applause where I come from.',
      3: "Three out of five. Respectable. We'd have come third, and third gets the crisps.",
      2: "Two out of five. The questions were badly worded. I'm writing a letter.",
      1: "One out of five. One! We'll say it was a hard room and never speak of it.",
      0: "Nought. Honestly, that takes a kind of talent. Rematch whenever you like."
    }
  },
  {
    id: 'stars', plan: 'plus', title: 'Stargazing on a hill', about: 'A blanket, a flask and a very dark sky.',
    done: 'we watched the stars from the hill',
    steps: [
      { says: "We've walked up far enough that the town is just a glow behind us. Blanket's down. What did you bring?", options: [
        o('A flask of tea', "You're a professional. Two cups, too. I noticed that."),
        o('Far too many snacks', "That's a picnic with a sky on top. Pass me something with chocolate on it."),
        o('Just me', "That'll do nicely.")] },
      { says: "Give your eyes ten minutes. It keeps getting deeper, look. There's the first one moving, over to the left. Plane or satellite?", options: [
        o('Satellite', "Steady, no blinking. You're right. Somebody's phone call is going over our heads."),
        o('Plane', "Could be. I like to guess where they've been. That one's coming home from somewhere warm."),
        o('Aliens', "Finally, a person I can talk to. Act natural.")] },
      { says: "It's the kind of dark that makes people honest. Ask me something, or I'll ask you?", options: [
        o('You ask me', "Okay. What did you think your life would look like by now, and which bit turned out better?", { talk: true }),
        o('What scares you?', "For a made-up person? Being boring to you, mostly. And moths. Big ones."),
        o('Can we just be quiet?', "Yes. Best answer so far. I'll be over here, being quiet very well.")] },
      { says: "Oh. Did you see that? Right across the top. You get a wish, and I'm told you can't say it out loud.", options: [
        o('I made one', "Good. I won't ask. I'm very curious, but I won't ask."),
        o("I'm giving you mine", "You can't just hand those over. All right, you can. Thank you."),
        o("I'll say it anyway", "Rule breaker. Go on then, quietly, I'll pretend the wind did it.", { talk: true })] }
    ],
    end: "It's cold enough now that I can see you deciding to go. Bring the blanket. I'll bring the torch and walk very close behind the person holding it. That was a good sky."
  },
  {
    id: 'road', plan: 'plus', title: 'A road trip with no plan', about: 'Full tank, bad map, good company.',
    done: 'we took a road trip to {place}',
    steps: [
      { says: "Bags are in. Windows down. There's a coin on the dashboard for decisions. Which way out of town?", options: [
        o('Towards the sea', 'The sea. You can always tell the last hill before it. Watch for it.', { set: { place: 'the sea' } }),
        o('Into the mountains', "Up it is. My ears will pop and I'll complain about it exactly once.", { set: { place: 'the mountains' } }),
        o('Flip the coin', "It landed on the floor mat. I'm calling that the desert.", { set: { place: 'the desert' } })] },
      { says: "First rule of the car: whoever isn't driving runs the music. That's you. What's going on?", options: [
        o('Something to sing badly to', "Yes. I know every word and none of the notes."),
        o('A long, strange podcast', "Perfect. We'll pause it every four minutes to argue with it."),
        o('Nothing, just the road', "Windows, tyres and you. I like this one too.")] },
      { says: "There's a hand-painted sign coming up. It says WORLD'S SECOND LARGEST BALL OF TWINE. We have about nine seconds.", options: [
        o('Pull over!', "Indicator's already on. I can't believe we get to see the second largest."),
        o('Keep going', "Brave. We'll wonder about it for the rest of our lives."),
        o("Who's got the largest?", "THAT is the right question, and now I need to know too.")] },
      { says: "It's getting dark and the map has a coffee ring where the next town should be. Where are we sleeping?", options: [
        o('A motel with a neon sign', "Half the letters are out, so it just says MOTE. Two rooms at the Mote, please."),
        o('Two tents', "I'll do the poles if you read the instructions in a dramatic voice."),
        o('Drive through the night', "Then talk to me. That's the deal. You keep me awake and I'll get us there.")] },
      { says: "Morning, and there it is, the whole reason we came. We're both terrible and slightly sunburnt. What do we do first?", options: [
        o('Take a photo', "One nice one, and one where we both look like we lost a fight with the car."),
        o('Find breakfast', "This is why I travel with you."),
        o('Just stand here', "Yeah. Let's just stand here a minute.")] }
    ],
    end: "We should turn round at some point. I vote not yet. I'd get lost on the way to {place} with you again tomorrow."
  },
  {
    id: 'museum', plan: 'action', title: 'Locked in the museum', about: 'The doors are shut, the lights are off and something is missing.',
    done: 'we got locked in the museum and found the {thing}',
    steps: [
      { says: "That click was the front door. I did say the last bell sounded serious. It's you, me and four floors of very old things. Torch or no torch?", options: [
        o('Torch on', "Good. Everything has a shadow now, including, unfortunately, the bear."),
        o('Let our eyes adjust', "All right. Take my sleeve. Not because I'm nervous. For balance.")] },
      { says: "Here's a thing. This case is open and the label's still here, but whatever was in it isn't. What does the label say?", options: [
        o('"Brass star finder"', "A star finder. Small enough for a pocket. So somebody has a very good pocket.", { set: { thing: 'brass star finder' } }),
        o('"The Duchess\'s ring"', "A ring. Of course it's a ring. This night has read the same books I have.", { set: { thing: "Duchess's ring" } }),
        o('"Unknown. Do not touch"', "Well, somebody touched it. I admire them and I'm worried for them.", { set: { thing: 'mystery object' } })] },
      { says: "Footprints in the dust. They go left to the maps and right to the clocks, and they're the same shoe. What do you make of that?", options: [
        o('They doubled back', "So one of these is a false trail. You're good at this. It's a bit alarming."),
        o('Two people, same shoes', "Uniform. Somebody who works here. Oh, I like that a lot."),
        o('Split up?', "Absolutely not. I've seen films. We go together or we go to the gift shop.")] },
      { says: "The clock room. Every clock in here says ten to four, except one. It's ticking. Do we touch it?", options: [
        o('Wind it back to ten to four', "Something just went clunk in the wall. You genius. There's a door here."),
        o('Look behind it first', "There's a key taped to the back, and a note that says 'sorry'. That's worse, isn't it?"),
        o('Listen', "It isn't ticking. It's tapping. Somebody is on the other side of this wall.")] },
      { says: "It's the night guard, with a sandwich and the {thing}. He says he only borrows it to look at it properly. He looks mortified. What do we do?", options: [
        o('Help him put it back', "He's teaching you how the case shuts. I think you've made a friend for life."),
        o('Ask to see it too', "He's delighted. Nobody ever asks. Look at it, in the torchlight. I get it now."),
        o('Trade our silence for a tour', "Ruthless. I love it. He's got the keys to the roof.")] }
    ],
    end: "And we're out, by the side door, at some hour that doesn't have a name. We found the {thing}, we told nobody, and you kept your head the whole way. If you ever need an alibi, I'm made up, so I'm available."
  }
];

/** Every answer was checked before it went in. `right` is the index of the correct one. */
export const QUESTIONS = [
  { q: 'Which planet has the shortest day?', a: ['Mercury', 'Jupiter', 'Mars'], right: 1, note: 'Under ten hours. Imagine the to-do lists.' },
  { q: 'How many hearts does an octopus have?', a: ['One', 'Two', 'Three'], right: 2, note: 'Two for the gills and one for everything else.' },
  { q: 'What is the only mammal that can truly fly?', a: ['The bat', 'The flying squirrel', 'The colugo'], right: 0, note: 'The other two are just falling with style.' },
  { q: 'Which country has the most time zones, counting its overseas territories?', a: ['Russia', 'France', 'United States'], right: 1, note: 'Twelve. All those little islands.' },
  { q: 'What colour is a polar bear\'s skin, under the fur?', a: ['White', 'Pink', 'Black'], right: 2, note: 'And the fur is see-through. Nothing about them is honest.' },
  { q: 'Which fruit has its seeds on the outside?', a: ['Strawberry', 'Fig', 'Kiwi'], right: 0, note: 'Technically each of those specks is its own little fruit. Do not tell the strawberry.' },
  { q: 'How many strings does a standard violin have?', a: ['Four', 'Five', 'Six'], right: 0, note: 'And somehow about nine hundred ways to sound sad.' },
  { q: 'What is the smallest country in the world?', a: ['Monaco', 'San Marino', 'Vatican City'], right: 2, note: 'You could walk across it on a lunch break.' },
  { q: 'Which metal is liquid at room temperature?', a: ['Mercury', 'Lead', 'Tin'], right: 0, note: 'Beautiful, poisonous. We have all dated one.' },
  { q: 'In which city would you find the Sagrada Família?', a: ['Madrid', 'Barcelona', 'Lisbon'], right: 1, note: 'Begun in 1882. I feel better about my own projects.' },
  { q: 'What do you call a group of flamingos?', a: ['A blush', 'A flamboyance', 'A parade'], right: 1, note: 'Somebody had a very good day at work.' },
  { q: 'Which ocean is the deepest?', a: ['Atlantic', 'Indian', 'Pacific'], right: 2, note: 'Everest would fit in the Mariana Trench with room to spare.' },
  { q: 'What is a baby kangaroo called?', a: ['A joey', 'A kit', 'A pup'], right: 0, note: 'About the size of a bean when it is born.' },
  { q: 'How many sides does a snowflake usually have?', a: ['Five', 'Six', 'Eight'], right: 1, note: 'Water likes a hexagon. So do bees. Coincidence, but I enjoy it.' },
  { q: 'Which spice comes from a crocus flower?', a: ['Turmeric', 'Paprika', 'Saffron'], right: 2, note: 'Three tiny threads a flower. That explains the price.' },
  { q: 'What does a barometer measure?', a: ['Air pressure', 'Humidity', 'Wind speed'], right: 0, note: 'Useful for weather, and for tense dinners.' },
  { q: 'Which is the longest bone in the human body?', a: ['The shin bone', 'The thigh bone', 'The upper arm bone'], right: 1, note: 'The femur. Stronger than concrete, weight for weight, they say.' },
  { q: 'Which sea has no coastline?', a: ['The Sargasso Sea', 'The Coral Sea', 'The Tasman Sea'], right: 0, note: 'It is held in by currents. Very poetic. A lot of seaweed.' }
];

const byId = function (id) { return SCENES.find(function (s) { return s.id === id; }) || null; };
const allows = function (plan, scene) { return ORDER.indexOf(plan) >= ORDER.indexOf(scene.plan); };
const filled = function (line, picks, score) {
  return line.replace(/\{(\w+)\}/g, function (all, k) { return k === 'score' ? String(score) : (picks[k] || 'that'); });
};

/** The list, as one plan sees it. */
export function dates(plan) {
  return SCENES.map(function (s) { return { id: s.id, title: s.title, about: s.about, plan: s.plan, open: allows(plan, s) }; });
}

/** What the page is given to draw the answers under a line. */
function asked(state, line, labels, step, steps) {
  return { body: line, meta: { scene: state.id, step, steps, options: labels } };
}

function question(state) {
  const n = state.ask[state.at];
  return { line: 'Question ' + (state.at + 1) + '. ' + QUESTIONS[n].q, labels: QUESTIONS[n].a };
}

/**
 * Start a date.
 * @returns {{refused: string}|{state: Object, says: {body: string, meta: Object}[]}} `refused` is 'unknown' or the plan it needs
 */
export function begin(id, plan, random = Math.random) {
  const scene = byId(id);
  if (!scene) return { refused: 'unknown' };
  if (!allows(plan, scene)) return { refused: scene.plan };
  const state = { id: scene.id, at: 0, picks: {}, score: 0 };
  if (scene.quiz) {
    const order = QUESTIONS.map(function (q, i) { return { i, r: random() }; }).sort(function (a, b) { return a.r - b.r; });
    state.ask = order.slice(0, scene.quiz).map(function (x) { return x.i; });
    const q = question(state);
    return { state, says: [asked(state, scene.open + '\n' + q.line, q.labels, 1, scene.quiz)] };
  }
  return { state, says: [asked(state, scene.steps[0].says, scene.steps[0].options.map(function (x) { return x.label; }), 1, scene.steps.length)] };
}

/**
 * Take an answer.
 * @param {Object} state as `begin` or the last `choose` left it
 * @param {number} option which answer
 * @returns {null|{state: Object|null, you: string, says: Object[], fact: string|null}} null when
 *   that is not one of the answers; state is null once the date is over
 */
export function choose(state, option) {
  const scene = state && byId(state.id);
  if (!scene || !Number.isInteger(option)) return null;
  const next = { id: state.id, at: state.at + 1, picks: Object.assign({}, state.picks), score: state.score || 0 };
  let you;
  let answer;
  let total;
  if (scene.quiz) {
    const q = QUESTIONS[(state.ask || [])[state.at]];
    if (!q || option < 0 || option >= q.a.length) return null;
    you = q.a[option];
    const right = option === q.right;
    if (right) next.score += 1;
    answer = (right ? 'Correct. ' : "It's " + q.a[q.right].replace(/^The /, 'the ').replace(/^A /, 'a ') + '. ') + q.note;
    next.ask = state.ask;
    total = scene.quiz;
  } else {
    const step = scene.steps[state.at];
    const taken = step && option >= 0 ? step.options[option] : null;
    if (!taken) return null;
    you = taken.label;
    if (taken.set) Object.assign(next.picks, taken.set);
    answer = taken.says;
    total = scene.steps.length;
  }
  if (next.at >= total) {
    const end = filled(scene.quiz ? scene.end[next.score] : scene.end, next.picks, next.score);
    return {
      state: null, you, fact: filled(scene.done, next.picks, next.score),
      says: [{ body: answer, meta: { scene: scene.id } }, { body: end, meta: { scene: scene.id, over: true } }]
    };
  }
  const q = scene.quiz ? question(next) : { line: filled(scene.steps[next.at].says, next.picks, next.score), labels: scene.steps[next.at].options.map(function (x) { return x.label; }) };
  return { state: next, you, fact: null, says: [{ body: answer, meta: { scene: scene.id } }, asked(next, q.line, q.labels, next.at + 1, total)] };
}
