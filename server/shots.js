/* ==========================================================================
   Zero Cost AI Dating — what a companion's photo can be of

   The whole list. A visitor picks a scene from it and never writes one: no
   words of theirs reach the image model, or this server. That is the filter.
   A list of banned words can be talked round; a closed list of scenes, each
   written here with the clothes it is in, cannot be steered anywhere.

   Three kinds of shot, and the plan each comes with:

     head    Free      a head-and-shoulders portrait
     full    Plus      the whole person, standing or walking
     action  Action    the person doing something

   Every scene is an everyday one and every person in it is dressed for it.
   ========================================================================== */
'use strict';

/** The photo plans, lowest first. Each one includes every shot before it. */
const TIERS = [
  { id: 'free', label: 'Free', shots: ['head'] },
  { id: 'plus', label: 'Plus', shots: ['head', 'full'] },
  { id: 'action', label: 'Action', shots: ['head', 'full', 'action'] }
];

/** The kinds of shot, in plan order, as the app names them. */
const SHOTS = [
  { id: 'head', label: 'Headshots', about: 'Face and shoulders' },
  { id: 'full', label: 'Full-body photos', about: 'Head to toe, out and about' },
  { id: 'action', label: 'Action shots', about: 'Doing something they love' }
];

/**
 * `words` are what somebody might type to ask for the scene; the app matches
 * them on the device. `scene` is the only text about it the model is given.
 */
const SCENES = [
  { id: 'cafe', shot: 'head', label: 'At a café', words: ['cafe', 'coffee', 'latte'], caption: 'Saved you the seat by the window.',
    scene: 'sitting at a small cafe table with a cup of coffee, wearing a soft knitted sweater, warm window light' },
  { id: 'park', shot: 'head', label: 'In the park', words: ['park', 'outside', 'outdoors', 'nature'], caption: 'Fresh air was a good idea.',
    scene: 'in a leafy city park, wearing a light jacket over a plain t-shirt, soft daylight' },
  { id: 'home', shot: 'head', label: 'At home', words: ['home', 'house', 'sofa', 'couch', 'now', 'selfie'], caption: 'Quiet one at home tonight.',
    scene: 'in a tidy living room with plants and books behind, wearing a plain crewneck sweater, soft window light' },
  { id: 'sunset', shot: 'head', label: 'At sunset', words: ['sunset', 'golden', 'evening'], caption: 'The light did all the work here.',
    scene: 'on a city rooftop at golden hour with the skyline softly blurred behind, wearing a denim jacket over a t-shirt' },

  { id: 'street', shot: 'full', label: 'City walk', words: ['street', 'city', 'walk', 'walking', 'outfit'], caption: 'Took the long way round.',
    scene: 'walking towards the camera along a quiet tree-lined city street, wearing straight-leg jeans, white sneakers and a casual jacket over a t-shirt, overcast soft light' },
  { id: 'gallery', shot: 'full', label: 'At a gallery', words: ['gallery', 'museum', 'art'], caption: 'I stood here for ten minutes.',
    scene: 'standing in a bright art gallery with large abstract paintings on white walls, wearing smart dark trousers, leather shoes and a neat long-sleeved top' },
  { id: 'beach', shot: 'full', label: 'Beach walk', words: ['beach', 'sea', 'seaside', 'ocean'], caption: 'Sand in my shoes. Worth it.',
    scene: 'walking along a wide sandy beach near the water, wearing rolled-up linen trousers and a loose linen shirt, holding a pair of sandals, soft late afternoon light' },
  { id: 'dinner', shot: 'full', label: 'Dressed for dinner', words: ['dinner', 'dressed', 'date', 'restaurant', 'fancy'], caption: 'Too much? I went with it.',
    scene: 'standing on a restaurant terrace with string lights at dusk, dressed up for dinner in a smart tailored blazer, dark trousers and polished shoes' },

  { id: 'hike', shot: 'action', label: 'Hiking', words: ['hike', 'hiking', 'trail', 'mountain', 'climb'], caption: 'The top was worth it.',
    scene: 'hiking up a rocky mountain trail mid-stride with one foot on a boulder, wearing hiking boots, hiking trousers, a fleece and a small backpack, wide mountain view behind' },
  { id: 'surf', shot: 'action', label: 'Surfing', words: ['surf', 'surfing', 'wave', 'waves'], caption: 'Stayed up for four whole seconds.',
    scene: 'riding a surfboard on a small green wave, knees bent and arms out for balance, wearing a full-length long-sleeved black wetsuit, spray in the air' },
  { id: 'dance', shot: 'action', label: 'Dancing', words: ['dance', 'dancing', 'salsa'], caption: 'Class ran late. No regrets.',
    scene: 'dancing mid-turn in a sunlit dance studio with a wooden floor, one arm raised, wearing loose trousers, dance shoes and a t-shirt, slight motion blur on the hands' },
  { id: 'cook', shot: 'action', label: 'Cooking', words: ['cook', 'cooking', 'kitchen', 'baking', 'bake'], caption: 'Dinner is nearly a success.',
    scene: 'cooking at a home stove, tossing vegetables in a pan with steam rising, wearing an apron over a long-sleeved shirt with the sleeves pushed up' }
];

const RANK = {};
TIERS.forEach(function (tier, i) { RANK[tier.id] = i; });

/**
 * @param {string} id a scene id
 * @returns {Object|null} the scene, or null for anything not on the list
 */
function sceneById(id) {
  for (let i = 0; i < SCENES.length; i += 1) if (SCENES[i].id === id) return SCENES[i];
  return null;
}

/**
 * Whether a plan includes a kind of shot. An unknown plan is no plan: it gets
 * what Free gets, and an unknown shot is in none.
 * @param {string} tier a plan id
 * @param {string} shot a shot id
 * @returns {boolean}
 */
function tierAllows(tier, shot) {
  const row = TIERS[Object.prototype.hasOwnProperty.call(RANK, tier) ? RANK[tier] : 0];
  return row.shots.indexOf(shot) !== -1;
}

/**
 * The lowest plan a kind of shot comes with.
 * @param {string} shot a shot id
 * @returns {string|null} a plan id
 */
function tierFor(shot) {
  for (let i = 0; i < TIERS.length; i += 1) if (TIERS[i].shots.indexOf(shot) !== -1) return TIERS[i].id;
  return null;
}

module.exports = { TIERS, SHOTS, SCENES, sceneById, tierAllows, tierFor };
