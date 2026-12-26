/* ==========================================================================
   Zero Cost AI Dating — profile editor
   Everything the matching engine reads about you, edited in one place: name,
   birthdate (with the 18+ guard), bio, interest chips, the five personality
   sliders, an optional location, photo links and the visibility toggles.
   The page keeps a live completeness meter and a live copy of the card other
   people swipe on, and it refuses to lose your work: edits are guarded by
   beforeunload until they are saved, or until the session they were made in
   ends.
   Page script for profile.html. Adds nothing to ZC beyond ZC.profile.
   ========================================================================== */
(function () {
  'use strict';

  window.ZC = window.ZC || {};
  const ZC = window.ZC;

  // Tolerate a duplicated <script> tag.
  if (ZC.profile && ZC.profile.mounted) return;

  // utils.js and data-store.js load before this file on every page. Without
  // them there is no editor to build, and saying so beats a half-drawn form.
  if (!ZC.util || typeof ZC.util.el !== 'function' || !ZC.store) {
    console.error('[zc.profile] profile.js needs js/utils.js and js/data-store.js first.');
    return;
  }

  const util = ZC.util;
  const el = util.el;

  /* ------------------------------------------------------------------------
     1. Constants
     ------------------------------------------------------------------------ */

  const NAME_MIN = 2;
  const NAME_MAX = 40;
  const BIO_MAX = 500;
  const BIO_GOOD = 40;
  const PRONOUN_MAX = 40;
  const LABEL_MAX = 60;
  const MAX_INTERESTS = 12;
  const MIN_INTERESTS = 3;
  const MAX_PHOTOS = 6;
  // Per link, and the reason it exists is `firestore.rules`: the photo list is
  // bounded there by the total characters across all six, because rules can
  // measure a joined list but cannot walk one. Without a limit here, pasting one
  // enormous link would be accepted by this form and then refused on save with
  // nothing to explain it. Six of these fit inside the rule's allowance exactly.
  const MAX_PHOTO_URL = 1024;
  const MIN_AGE = 18;
  const MAX_AGE = 120;
  const PREVIEW_TAGS = 6;

  // Two columns only when there is genuinely room for the form and the card.
  const WIDE_QUERY = '(min-width: 1000px)';

  const GENDERS = { woman: 'Woman', man: 'Man', nonbinary: 'Non-binary', other: 'Something else' };

  // The five axes, in the order they appear in the form. `key` matches both
  // the input ids in profile.html and the UserDoc personality fields.
  const AXES = [
    { key: 'openness', label: 'Openness' },
    { key: 'conscientiousness', label: 'Reliability' },
    { key: 'extraversion', label: 'Social energy' },
    { key: 'agreeableness', label: 'Warmth' },
    { key: 'stability', label: 'Emotional steadiness' }
  ];

  // Friendly names for the interest categories defined in seed-data.js.
  const CATEGORY_LABELS = {
    outdoors: 'Outdoors',
    arts: 'Arts and culture',
    food: 'Food and drink',
    music: 'Music',
    fitness: 'Fitness',
    tech: 'Tech and science',
    travel: 'Travel',
    homebody: 'Homebody',
    social: 'Social',
    mindful: 'Mindful'
  };

  // A small bundled gazetteer — enough to place everyone in the seed data plus
  // a spread of other cities. Approximate city-centre coordinates only: this
  // app never stores a precise position.
  const CITIES = [
    { label: 'Portland, OR', lat: 45.5152, lng: -122.6784 },
    { label: 'Vancouver, WA', lat: 45.6387, lng: -122.6615 },
    { label: 'Seattle, WA', lat: 47.6062, lng: -122.3321 },
    { label: 'San Francisco, CA', lat: 37.7749, lng: -122.4194 },
    { label: 'Oakland, CA', lat: 37.8044, lng: -122.2712 },
    { label: 'Los Angeles, CA', lat: 34.0522, lng: -118.2437 },
    { label: 'San Diego, CA', lat: 32.7157, lng: -117.1611 },
    { label: 'Denver, CO', lat: 39.7392, lng: -104.9903 },
    { label: 'Austin, TX', lat: 30.2672, lng: -97.7431 },
    { label: 'Chicago, IL', lat: 41.8781, lng: -87.6298 },
    { label: 'Minneapolis, MN', lat: 44.9778, lng: -93.265 },
    { label: 'Atlanta, GA', lat: 33.749, lng: -84.388 },
    { label: 'Brooklyn, NY', lat: 40.6782, lng: -73.9442 },
    { label: 'New York, NY', lat: 40.7128, lng: -74.006 },
    { label: 'Boston, MA', lat: 42.3601, lng: -71.0589 },
    { label: 'Philadelphia, PA', lat: 39.9526, lng: -75.1652 },
    { label: 'Miami, FL', lat: 25.7617, lng: -80.1918 },
    { label: 'Mexico City, MX', lat: 19.4326, lng: -99.1332 },
    { label: 'Toronto, ON', lat: 43.6532, lng: -79.3832 },
    { label: 'Vancouver, BC', lat: 49.2827, lng: -123.1207 },
    { label: 'London, UK', lat: 51.5074, lng: -0.1278 },
    { label: 'Manchester, UK', lat: 53.4808, lng: -2.2426 },
    { label: 'Dublin, IE', lat: 53.3498, lng: -6.2603 },
    { label: 'Paris, FR', lat: 48.8566, lng: 2.3522 },
    { label: 'Berlin, DE', lat: 52.52, lng: 13.405 },
    { label: 'Amsterdam, NL', lat: 52.3676, lng: 4.9041 },
    { label: 'Barcelona, ES', lat: 41.3874, lng: 2.1686 },
    { label: 'Lisbon, PT', lat: 38.7223, lng: -9.1393 },
    { label: 'Stockholm, SE', lat: 59.3293, lng: 18.0686 },
    { label: 'Lagos, NG', lat: 6.5244, lng: 3.3792 },
    { label: 'Nairobi, KE', lat: -1.2921, lng: 36.8219 },
    { label: 'Cape Town, ZA', lat: -33.9249, lng: 18.4241 },
    { label: 'Mumbai, IN', lat: 19.076, lng: 72.8777 },
    { label: 'Bengaluru, IN', lat: 12.9716, lng: 77.5946 },
    { label: 'Singapore, SG', lat: 1.3521, lng: 103.8198 },
    { label: 'Seoul, KR', lat: 37.5665, lng: 126.978 },
    { label: 'Tokyo, JP', lat: 35.6762, lng: 139.6503 },
    { label: 'Sydney, AU', lat: -33.8688, lng: 151.2093 },
    { label: 'Melbourne, AU', lat: -37.8136, lng: 144.9631 },
    { label: 'Auckland, NZ', lat: -36.8485, lng: 174.7633 },
    { label: 'São Paulo, BR', lat: -23.5505, lng: -46.6333 },
    { label: 'Buenos Aires, AR', lat: -34.6037, lng: -58.3816 }
  ];

  // The completeness meter. Weights add up to 100; every entry doubles as the
  // "next thing to do" hint, so the copy has to read as an instruction. A
  // name and pronouns are counted on what of them can be seen
  // (ZC.util.visibleText), as the header and the preview draw them and as a
  // save counts a name. Counted as typed, two U+200F made a name, "90%
  // complete" and "Next: add a photo link.", and U+200F alone pronouns,
  // while the header drew nothing for either.
  const COMPLETENESS = [
    { weight: 10, label: 'a display name', test: function (s) { return util.visibleText(s.displayName).length >= NAME_MIN; } },
    { weight: 15, label: 'your birthdate', test: function (s) { return isAdult(s.birthdate); } },
    { weight: 5, label: 'your pronouns', test: function (s) { return util.visibleText(s.pronouns).length > 0; } },
    { weight: 20, label: 'a bio of at least ' + BIO_GOOD + ' characters', test: function (s) { return s.bio.trim().length >= BIO_GOOD; } },
    { weight: 15, label: 'at least ' + MIN_INTERESTS + ' interests', test: function (s) { return s.interests.length >= MIN_INTERESTS; } },
    { weight: 10, label: 'a move on the personality sliders', test: function (s) { return AXES.some(function (axis) { return s.personality[axis.key] !== 50; }); } },
    { weight: 15, label: 'a location', test: function (s) { return !!s.coords; } },
    { weight: 10, label: 'a photo link', test: function (s) { return s.photos.length > 0; } }
  ];

  // Fields that can show an inline error, in the order we focus them.
  const ERROR_FIELDS = {
    name: { field: 'field-name', error: 'error-name', input: 'input-name' },
    birthdate: { field: 'field-birthdate', error: 'error-birthdate', input: 'input-birthdate' },
    pronouns: { field: 'field-pronouns', error: 'error-pronouns', input: 'input-pronouns' },
    bio: { field: 'field-bio', error: 'error-bio', input: 'input-bio' },
    interests: { field: 'field-interests', error: 'error-interests', input: null },
    location: { field: 'field-location', error: 'error-location', input: 'input-location' },
    photo: { field: 'field-photo', error: 'error-photo', input: 'input-photo' }
  };
  const ERROR_ORDER = ['name', 'birthdate', 'pronouns', 'bio', 'interests', 'location', 'photo'];

  /* ------------------------------------------------------------------------
     2. Small helpers
     ------------------------------------------------------------------------ */

  function id(name) {
    return document.getElementById(name);
  }

  function clearNode(node) {
    while (node && node.firstChild) node.removeChild(node.firstChild);
  }

  function toast(message, kind) {
    if (ZC.ui && typeof ZC.ui.toast === 'function') ZC.ui.toast(message, kind || 'info');
  }

  function setBusy(button, busy, label) {
    if (ZC.ui && typeof ZC.ui.setBusy === 'function') ZC.ui.setBusy(button, busy, label);
  }

  /**
   * Whether the focused element shows its focus ring. The page hands the
   * focus on from a control that went away to its neighbour only when it
   * does, because then the person can see where it went. In Chromium 158 the
   * ring shows on what Tab has focused and on what a script focuses after a
   * key press, such as the button a confirmation answered from the keyboard
   * gives the focus back to. It does not show on a button a click, a tap or a
   * screen reader's activation has just focused (Chromium focuses all three
   * as a mouse press), nor on what a script focuses after that, nor on
   * anything while the window or tab is not in front. A browser that does
   * not know :focus-visible throws on it, and is answered no.
   * @param {Element|null} node the focused element
   * @returns {boolean}
   */
  function showsRing(node) {
    try {
      return !!node && node !== document.body && node.matches(':focus-visible');
    } catch (err) {
      return false;
    }
  }

  /**
   * Join a short list into English prose: 'a', 'a and b', 'a, b and c'.
   * @param {string[]} items phrases to join
   * @returns {string}
   */
  function joinList(items) {
    const list = (items || []).filter(Boolean);
    if (!list.length) return '';
    if (list.length === 1) return list[0];
    return list.slice(0, -1).join(', ') + ' and ' + list[list.length - 1];
  }

  /**
   * Is this birthdate a real date that makes the owner 18 or over?
   * @param {string} value 'YYYY-MM-DD'
   * @returns {boolean}
   */
  function isAdult(value) {
    const age = value ? util.ageFromBirthdate(value) : null;
    return age !== null && age >= MIN_AGE && age <= MAX_AGE;
  }

  /**
   * 'YYYY-MM-DD' for a date this many years before today — used for the
   * birthdate input's min/max, which would otherwise rot in the markup.
   * @param {number} years how far back to go
   * @returns {string}
   */
  function isoYearsAgo(years) {
    const d = new Date();
    d.setFullYear(d.getFullYear() - years);
    const month = d.getMonth() + 1;
    const day = d.getDate();
    return d.getFullYear() + '-' + (month < 10 ? '0' : '') + month + '-' + (day < 10 ? '0' : '') + day;
  }

  /**
   * Human coordinates, e.g. '45.52°N, 122.68°W'.
   * @param {number} lat latitude
   * @param {number} lng longitude
   * @returns {string}
   */
  function formatCoords(lat, lng) {
    return Math.abs(lat).toFixed(2) + '°' + (lat >= 0 ? 'N' : 'S') + ', ' +
      Math.abs(lng).toFixed(2) + '°' + (lng >= 0 ? 'E' : 'W');
  }

  /**
   * The closest bundled city to a point.
   * @param {number} lat latitude
   * @param {number} lng longitude
   * @returns {{city: Object, km: number}|null}
   */
  function nearestCity(lat, lng) {
    let best = null;
    CITIES.forEach(function (city) {
      const km = util.haversineKm({ lat: lat, lng: lng }, { lat: city.lat, lng: city.lng });
      if (km === null) return;
      if (!best || km < best.km) best = { city: city, km: km };
    });
    return best;
  }

  /* ------------------------------------------------------------------------
     3. Element references
     ------------------------------------------------------------------------ */

  const refs = {
    loading: id('profile-loading'),
    error: id('profile-error'),
    errorText: id('profile-error-text'),
    retry: id('retry-btn'),
    main: id('profile-main'),
    layout: id('profile-layout'),
    previewPane: id('preview-pane'),

    pageTitle: id('page-title'),
    pageSub: id('page-sub'),
    onboardingPill: id('onboarding-pill'),
    onboardingHead: id('onboarding-head'),

    heroPhoto: id('hero-photo'),
    heroName: id('hero-name'),
    heroMeta: id('hero-meta'),
    heroBadge: id('hero-badge'),
    completenessBar: id('completeness-bar'),
    completenessFill: id('completeness-fill'),
    completenessLabel: id('completeness-label'),
    completenessHint: id('completeness-hint'),

    form: id('profile-form'),
    name: id('input-name'),
    birthdate: id('input-birthdate'),
    gender: id('input-gender'),
    pronouns: id('input-pronouns'),
    bio: id('input-bio'),
    bioCount: id('bio-count'),

    interestGroups: id('interest-groups'),
    interestCount: id('interest-count'),
    interestBadge: id('interest-badge'),

    city: id('select-city'),
    location: id('input-location'),
    locationStatus: id('location-status'),
    locate: id('btn-locate'),
    clearLocation: id('btn-clear-location'),

    photoGrid: id('photo-grid'),
    photoInput: id('input-photo'),
    photoAdd: id('btn-add-photo'),
    photoAddRow: id('photo-add-row'),
    photoBadge: id('photo-badge'),

    showAge: id('toggle-show-age'),
    showDistance: id('toggle-show-distance'),

    saveRow: id('save-row'),
    saveStatus: id('save-status'),
    save: id('save-btn'),
    discard: id('discard-btn'),
    start: id('start-btn'),

    previewPhoto: id('preview-photo'),
    previewName: id('preview-name'),
    previewAge: id('preview-age'),
    previewMeta: id('preview-meta'),
    previewBio: id('preview-bio'),
    previewTags: id('preview-tags')
  };

  // Nothing to do unless we are actually on profile.html.
  if (!refs.form || !refs.main) return;

  /* ------------------------------------------------------------------------
     4. State
     ------------------------------------------------------------------------ */

  const state = {
    uid: '',
    doc: null,
    displayName: '',
    birthdate: '',
    gender: 'other',
    pronouns: '',
    bio: '',
    interests: [],
    personality: { openness: 50, conscientiousness: 50, extraversion: 50, agreeableness: 50, stability: 50 },
    coords: null,
    locationLabel: '',
    photos: [],
    showAge: true,
    showDistance: true,
    dirty: false
  };

  const chipInputs = {};
  const chipLabels = {};
  let tagOrder = [];
  // The stored value of every field, as snapshot() writes it, as of the last
  // load or save. Kept field by field because a save sends only the fields
  // that differ from it, plus, on the save that completes a profile, the
  // birthdate and age that go with the flag (see buildPatch). A field is sent
  // whole: the five personality sliders are one field, as are the interests
  // and the photos, so when two profile tabs each move a different slider,
  // the later save puts the earlier one's slider back.
  let baseline = {};
  let savedText = 'Everything here is saved.';
  let saving = false;
  let leaving = false;
  // Whether the form has been painted from a stored document yet.
  let painted = false;
  const onboarding = util.qs('onboarding') === '1';

  /**
   * A stable string for each field the Save button can write, normalised the
   * way it is written. Comparing it with the baseline is all the unsaved-changes
   * tracking we need, and it is also how a save knows which fields to send.
   * @param {Object} [source] values shaped like `state`; `state` when omitted
   * @returns {Object} field name to JSON string
   */
  function snapshot(source) {
    const s = source || state;
    const values = {
      displayName: s.displayName.trim(),
      birthdate: s.birthdate,
      gender: s.gender,
      pronouns: s.pronouns.trim(),
      bio: s.bio.trim(),
      interests: s.interests,
      personality: s.personality,
      coords: s.coords,
      locationLabel: s.locationLabel.trim(),
      photos: s.photos,
      showAge: s.showAge,
      showDistance: s.showDistance
    };
    const out = {};
    Object.keys(values).forEach(function (key) { out[key] = JSON.stringify(values[key]); });
    return out;
  }

  /**
   * The fields of a snapshot that differ from the baseline: the ones a save
   * sends, besides the birthdate that goes with the flag on the save that
   * completes a profile (see buildPatch). The coordinates and the label are
   * written together, as
   * `profile.location`, so a change to either sends both.
   * @param {Object} current a snapshot()
   * @returns {string[]} field names
   */
  function fieldsToSend(current) {
    const keys = Object.keys(current).filter(function (key) { return current[key] !== baseline[key]; });
    if (keys.indexOf('coords') !== -1 && keys.indexOf('locationLabel') === -1) keys.push('locationLabel');
    if (keys.indexOf('locationLabel') !== -1 && keys.indexOf('coords') === -1) keys.push('coords');
    return keys;
  }

  /**
   * Recompute the unsaved-changes flag and reflect it in the save bar.
   * @returns {void}
   */
  function markDirty() {
    state.dirty = fieldsToSend(snapshot()).length > 0;
    const text = state.dirty ? 'Unsaved changes.' : savedText;
    // Only write when it actually changed: this is a live region, and it runs
    // on every keystroke.
    if (refs.saveStatus.textContent !== text) refs.saveStatus.textContent = text;
    // Discard is disabled once there is nothing to discard, and confirming it
    // gives the focus back to it just before that happens: a disabled button
    // cannot keep the focus, so Chromium dropped it on <body>. It goes to
    // Save, Discard's neighbour in the bar. Read before disabling, because
    // Chromium 141 has the focus on <body> within the task that disables it.
    // Only when the focus given back shows its ring (see showsRing), as it
    // does after a confirmation answered from the keyboard: answered with the
    // mouse, the focus went to Save unseen, and the Space a mouse user presses
    // to scroll the page pressed Save instead, a write nobody asked for.
    // Answered with no ring showing, it goes to the save bar, a group named by
    // its status line that no key presses (profile.html), and not to <body>:
    // a screen reader's activation is such an answer too, Chromium focusing
    // what it activates as a mouse press does, and left on <body> the screen
    // reader was moved to the document. On the bar the Space still scrolls
    // the page.
    const onDiscard = document.activeElement === refs.discard;
    const keyed = onDiscard && showsRing(refs.discard);
    refs.discard.disabled = !state.dirty;
    if (onDiscard && refs.discard.disabled) {
      if (keyed) refs.save.focus();
      else refs.saveRow.focus({ preventScroll: true });
    }
  }

  /* ------------------------------------------------------------------------
     5. Reading the user document into the form
     ------------------------------------------------------------------------ */

  /**
   * The editable fields of a UserDoc, shaped like `state`, dropping anything
   * that no longer matches the contract (unknown interest slugs, non-https
   * photos).
   * @param {Object} doc UserDoc
   * @returns {Object} the fields snapshot() reads
   */
  function fromDoc(doc) {
    const user = doc || {};
    const profile = user.profile || {};
    const personality = profile.personality || {};
    const known = ZC.INTEREST_BY_SLUG || {};
    const out = {};

    out.displayName = String(user.displayName || '');
    out.birthdate = typeof profile.birthdate === 'string' ? profile.birthdate : '';
    out.gender = GENDERS[profile.gender] ? profile.gender : 'other';
    out.pronouns = String(profile.pronouns || '');
    out.bio = String(profile.bio || '').slice(0, BIO_MAX);

    out.interests = (Array.isArray(profile.interests) ? profile.interests : [])
      .filter(function (slug) { return typeof slug === 'string' && known[slug]; })
      .slice(0, MAX_INTERESTS);

    out.personality = {};
    AXES.forEach(function (axis) {
      const raw = Number(personality[axis.key]);
      // A missing axis means "no opinion", which is the middle, not zero.
      out.personality[axis.key] = isFinite(raw) ? Math.round(util.clamp(raw, 0, 100)) : 50;
    });

    const location = profile.location;
    if (location && isFinite(Number(location.lat)) && isFinite(Number(location.lng))) {
      out.coords = { lat: Number(location.lat), lng: Number(location.lng) };
      out.locationLabel = String(location.label || '');
    } else {
      out.coords = null;
      out.locationLabel = '';
    }

    out.photos = (Array.isArray(profile.photos) ? profile.photos : [])
      .map(function (url) { return typeof url === 'string' ? url.trim() : ''; })
      .filter(function (url) { return /^https:\/\//i.test(url); })
      .slice(0, MAX_PHOTOS);

    out.showAge = profile.showAge !== false;
    out.showDistance = profile.showDistance !== false;
    return out;
  }

  /**
   * Copy a UserDoc into the editor's state.
   * @param {Object} doc UserDoc
   * @returns {void}
   */
  function readDoc(doc) {
    const user = doc || {};
    state.doc = user;
    state.uid = user.uid || state.uid;
    Object.assign(state, fromDoc(user));
  }

  /**
   * Every control the form is painted into, with what the state puts there.
   * Each change the person makes is written into the state as it happens, and
   * this page sets a control only from the state, so the two only part when
   * something else sets one, as the browser does on Back.
   * @returns {Array<Array>} [control, property, value, field] for each, where
   *   field is the snapshot() key the value comes from
   */
  function controlValues() {
    const values = [
      [refs.name, 'value', state.displayName, 'displayName'],
      [refs.birthdate, 'value', state.birthdate, 'birthdate'],
      [refs.gender, 'value', state.gender, 'gender'],
      [refs.pronouns, 'value', state.pronouns, 'pronouns'],
      [refs.bio, 'value', state.bio, 'bio'],
      // The picker's value comes from the label and the coordinates both (see
      // citySelectValue), so it is listed under each. Under the label alone, a
      // save that took up other coordinates stored under the same label in
      // another tab left the picker on that city.
      [refs.city, 'value', citySelectValue(), 'locationLabel'],
      [refs.city, 'value', citySelectValue(), 'coords'],
      [refs.location, 'value', state.locationLabel, 'locationLabel'],
      [refs.showAge, 'checked', state.showAge, 'showAge'],
      [refs.showDistance, 'checked', state.showDistance, 'showDistance']
    ];

    AXES.forEach(function (axis) {
      const slider = id('range-' + axis.key);
      if (slider) values.push([slider, 'value', String(state.personality[axis.key]), 'personality']);
    });

    tagOrder.forEach(function (slug) {
      if (chipInputs[slug]) values.push([chipInputs[slug], 'checked', state.interests.indexOf(slug) !== -1, 'interests']);
    });
    return values;
  }

  /**
   * Write the state into every control but the photo-link box, which holds
   * only what is being typed before Add, and clear every error but the one a
   * stored birthdate earns. Used on load and on discard, where all of it is
   * meant to go back to the stored document; a save that takes up fields
   * changed elsewhere writes only those (see rebase).
   * @returns {void}
   */
  function paintForm() {
    controlValues().forEach(function (entry) { entry[0][entry[1]] = entry[2]; });
    applyInterestState();
    renderPhotos();
    updateBioCount();
    updateAxisOutputs();
    updateLocationStatus();
    clearErrors();
    // A stored birthdate that a save would be refused over is said so now,
    // under its box. This page used to save a year typed short (0090-06-15
    // for 06/15/90) and now refuses one, so an account saved that way had
    // every save refused over it, a bio included, with nothing on screen
    // before the refusal to say the year was the matter. An empty one is
    // left for a save to ask for: that is every new account's first visit.
    if (state.birthdate) setError('birthdate', birthdateError(state.birthdate));
  }

  /* ------------------------------------------------------------------------
     6. Interests
     ------------------------------------------------------------------------ */

  /**
   * Display name for an interest category.
   * @param {string} category category key from the tag table
   * @returns {string}
   */
  function categoryLabel(category) {
    if (CATEGORY_LABELS[category]) return CATEGORY_LABELS[category];
    const text = String(category || 'Other');
    return text.charAt(0).toUpperCase() + text.slice(1);
  }

  /**
   * Build every interest chip once, grouped by category in tag-table order.
   * @returns {void}
   */
  function buildInterestChips() {
    const tags = Array.isArray(ZC.INTEREST_TAGS) ? ZC.INTEREST_TAGS : [];
    const order = [];
    const byCategory = {};

    tags.forEach(function (tag) {
      if (!tag || !tag.slug) return;
      const category = tag.category || 'other';
      if (!byCategory[category]) {
        byCategory[category] = [];
        order.push(category);
      }
      byCategory[category].push(tag);
      tagOrder.push(tag.slug);
    });

    clearNode(refs.interestGroups);

    if (!order.length) {
      refs.interestGroups.appendChild(el('p', {
        class: 'field-hint',
        text: 'The interest list could not be loaded, so interests cannot be edited right now.'
      }));
      return;
    }

    order.forEach(function (category) {
      refs.interestGroups.appendChild(el('fieldset', { class: 'stack stack-sm' }, [
        el('legend', { text: categoryLabel(category) }),
        el('div', { class: 'chip-group' }, byCategory[category].map(buildChip))
      ]));
    });
  }

  /**
   * One chip: a label carrying a visually hidden checkbox, so it keeps native
   * keyboard and screen-reader behaviour.
   * @param {Object} tag entry from ZC.INTEREST_TAGS
   * @returns {HTMLElement}
   */
  function buildChip(tag) {
    const input = el('input', {
      attrs: { type: 'checkbox', name: 'interests', value: tag.slug },
      on: { change: onInterestChange }
    });
    const children = [input];
    if (tag.emoji) children.push(el('span', { text: tag.emoji, attrs: { 'aria-hidden': 'true' } }));
    children.push(el('span', { text: tag.label || tag.slug }));

    const label = el('label', { class: 'chip' }, children);
    chipInputs[tag.slug] = input;
    chipLabels[tag.slug] = label;
    return label;
  }

  /**
   * Enforce the 12-tag cap the moment a chip is ticked, then take that chip's
   * interest out of the list or put it at the end.
   * @param {Event} event change event from a chip checkbox
   * @returns {void}
   */
  function onInterestChange(event) {
    const input = event.currentTarget;
    const checked = tagOrder.filter(function (slug) {
      return chipInputs[slug] && chipInputs[slug].checked;
    });
    if (input.checked && checked.length > MAX_INTERESTS) {
      input.checked = false;
      toast('Twelve interests is the cap — take one off to add another.', 'warn');
    }
    // Only the chip pressed moves: an interest the stored list holds keeps its
    // place there, and a new pick goes after them, in the order picked. It
    // used to be read off every chip in the table's order, which is not the
    // order every account stores: the demo account's is "hiking, coffee,
    // vinyl, …". So Camping ticked and unticked again, which changes nothing,
    // moved Vinyl from third to sixth in the preview's chips and Reading out
    // of the six it shows, said "Unsaved changes." with Discard on, asked
    // "Leave site?" on the way out, and Save stored the list in the table's
    // order. Measured in demo mode, from the keyboard and with the mouse, at
    // 390x844 and at 1280x800. A stored interest ticked again goes back to
    // its place too. Put last, Hiking unticked and ticked again said
    // "Unsaved changes." with Discard on and dropped out of the six chips the
    // preview shows, for the demo account and for a list stored in the
    // table's order, as this editor stored every list it saved until then,
    // at both sizes.
    const slug = input.value;
    const picked = state.interests.filter(function (one) { return one !== slug; });
    if (input.checked) picked.push(slug);
    let stored = [];
    try {
      stored = JSON.parse(baseline.interests || '[]');
    } catch (err) {
      stored = [];
    }
    if (!Array.isArray(stored)) stored = [];
    state.interests = stored.filter(function (one) { return picked.indexOf(one) !== -1; })
      .concat(picked.filter(function (one) { return stored.indexOf(one) === -1; }));
    applyInterestState();
    refreshAll();
  }

  /**
   * Reflect the current selection on the chips: tick marks, the disabled look
   * once the cap is reached, and the two counters.
   * @returns {void}
   */
  function applyInterestState() {
    const count = state.interests.length;
    const atCap = count >= MAX_INTERESTS;

    tagOrder.forEach(function (slug) {
      const input = chipInputs[slug];
      const label = chipLabels[slug];
      if (!input || !label) return;
      const selected = input.checked;
      label.classList.toggle('is-selected', selected);
      // Past the cap, unpicked chips go quiet rather than silently failing.
      input.disabled = !selected && atCap;
      label.classList.toggle('is-disabled', !selected && atCap);
    });

    refs.interestBadge.textContent = count + ' / ' + MAX_INTERESTS;
    refs.interestCount.textContent = atCap
      ? 'All ' + MAX_INTERESTS + ' chosen — remove one to pick something else.'
      : count + ' of ' + MAX_INTERESTS + ' chosen.';
  }

  /* ------------------------------------------------------------------------
     7. Photos
     ------------------------------------------------------------------------ */

  // Links that have already failed once, so a rerender does not queue the
  // same doomed request again on every keystroke.
  const brokenPhotos = {};
  let avatarCache = { key: '', uri: '' };

  /**
   * The generated avatar this account falls back to, which follows the name
   * as you type it. Memoised because it is asked for on every render.
   * @returns {string} data URI
   */
  function avatarFallback() {
    const name = state.displayName.trim() || 'You';
    const key = state.uid + '|' + name;
    if (avatarCache.key !== key) {
      avatarCache = { key: key, uri: util.avatarDataUri(state.uid || 'zc', name) };
    }
    return avatarCache.uri;
  }

  /**
   * Point an <img> at a URL, falling back to the generated avatar when the
   * link is empty or the image fails to load (hotlinks break all the time).
   * @param {HTMLImageElement} img target image
   * @param {string} url candidate URL
   * @returns {void}
   */
  function setImage(img, url) {
    const fallback = avatarFallback();
    const target = url && !brokenPhotos[url] ? url : fallback;
    img.onerror = function () {
      img.onerror = null;
      if (url) brokenPhotos[url] = true;
      img.src = avatarFallback();
    };
    if (img.getAttribute('src') !== target) img.src = target;
  }

  /**
   * Draw the six photo slots: filled ones preview the link and offer a remove
   * button, empty ones show as dashed placeholders. A keyboard focus the
   * redraw takes away is handed to the nearest control left.
   * @returns {void}
   */
  function renderPhotos() {
    // Every redraw rebuilds the slots, which removes the Remove button a
    // keyboard user was standing on, and the sixth photo disables the link box
    // and Add photo under whichever of them added it. Nothing put the focus
    // anywhere else, so Chromium dropped it on <body> and a screen reader was
    // moved to the document: after Remove photo 2, and after the sixth photo,
    // added with Enter in the box or with Add photo. Read before anything is
    // rebuilt or disabled, because Chromium 141 has the focus on <body> within
    // the task that disables a control (see updateControls in dashboard.js).
    //
    // Only a press on a control that shows its focus ring, as one reached
    // from the keyboard does, is handed on to the next control (see
    // showsRing). A click focuses the button it lands on too, without a ring,
    // and handed on from a click the focus went unseen to the next Remove
    // button: the Space a mouse user presses to scroll the page removed that
    // photo instead, and the one after a sixth photo added with Add photo
    // removed the sixth. Nor is it left on <body>: a screen reader's
    // activation reaches the page as exactly such a click, Chromium focusing
    // what it activates as a mouse press does, and on <body> the screen
    // reader was moved to the document again. A press with no ring leaves the
    // focus on the grid, a group named with the count of photos that no key
    // presses (profile.html), where the Space still scrolls the page.
    const active = document.activeElement;
    const keyed = showsRing(active);
    const removedAt = Array.prototype.indexOf.call(refs.photoGrid.querySelectorAll('.photo-remove'), active);
    const adding = active === refs.photoInput || active === refs.photoAdd;
    clearNode(refs.photoGrid);

    for (let i = 0; i < MAX_PHOTOS; i += 1) {
      const url = state.photos[i];
      if (url) {
        const img = el('img', {
          attrs: { alt: 'Photo ' + (i + 1), loading: 'lazy', referrerpolicy: 'no-referrer' }
        });
        setImage(img, url);
        const remove = el('button', {
          class: 'photo-remove',
          text: '×',
          attrs: { type: 'button', 'aria-label': 'Remove photo ' + (i + 1) },
          on: { click: removePhoto(i) }
        });
        refs.photoGrid.appendChild(el('div', { class: 'photo-slot' }, [img, remove]));
      } else {
        refs.photoGrid.appendChild(el('div', { class: 'photo-slot is-empty' }, [
          el('span', { text: i === state.photos.length ? 'Next slot' : 'Empty' })
        ]));
      }
    }

    refs.photoBadge.textContent = state.photos.length + ' / ' + MAX_PHOTOS;
    refs.photoGrid.setAttribute('aria-label', 'Photos, ' + state.photos.length + ' of ' + MAX_PHOTOS);
    refs.photoInput.disabled = state.photos.length >= MAX_PHOTOS;
    refs.photoAdd.disabled = state.photos.length >= MAX_PHOTOS;

    // The Remove button now in the slot that had the focus, which is the photo
    // after the one removed; the one before it when the last was removed; and
    // Add photo when none are left. Not the link box: someone removing photos
    // one after another from the keyboard would have their next Enter land in
    // an empty box, which asks for a link. A sixth photo goes to its own
    // Remove button, the nearest control the add row leaves.
    const removes = refs.photoGrid.querySelectorAll('.photo-remove');
    let next = null;
    if (removedAt !== -1) next = removes[Math.min(removedAt, removes.length - 1)] || refs.photoAdd;
    else if (adding && refs.photoAdd.disabled) next = removes[removes.length - 1] || null;
    if (next && !keyed) refs.photoGrid.focus({ preventScroll: true });
    else if (next) next.focus();
  }

  /**
   * Handler factory for the per-slot remove button.
   * @param {number} index slot index
   * @returns {Function} click handler
   */
  function removePhoto(index) {
    return function () {
      state.photos.splice(index, 1);
      setError('photo', '');
      renderPhotos();
      refreshAll();
      toast('Photo removed.', 'info');
    };
  }

  /**
   * Validate a pasted photo link and add it to the first free slot.
   * @returns {void}
   */
  function addPhoto() {
    const raw = refs.photoInput.value.trim();

    if (!raw) {
      setError('photo', 'Paste a link to an image first.');
      refs.photoInput.focus();
      return;
    }
    if (state.photos.length >= MAX_PHOTOS) {
      setError('photo', 'You already have ' + MAX_PHOTOS + ' photos. Remove one to add another.');
      return;
    }
    // https only: http images are blocked on a secure page anyway, and they
    // leak the visit to the host in the clear.
    if (!/^https:\/\//i.test(raw)) {
      setError('photo', 'Photo links must start with https:// — anything else gets blocked by the browser.');
      refs.photoInput.focus();
      return;
    }
    try {
      const parsed = new URL(raw);
      if (!parsed.hostname) throw new Error('no host');
    } catch (err) {
      setError('photo', 'That does not look like a complete web address.');
      refs.photoInput.focus();
      return;
    }
    if (raw.length > MAX_PHOTO_URL) {
      // "under 1024" was wrong by one: the test is `> MAX_PHOTO_URL`, so exactly
      // 1024 is accepted — and the hint beside this field says "up to 1024".
      setError('photo', 'That link is ' + (raw.length - MAX_PHOTO_URL) + ' characters too long — the limit is ' +
        MAX_PHOTO_URL + '.');
      refs.photoInput.focus();
      return;
    }
    if (state.photos.indexOf(raw) !== -1) {
      setError('photo', 'That photo is already on your profile.');
      return;
    }

    state.photos.push(raw);
    refs.photoInput.value = '';
    setError('photo', '');
    renderPhotos();
    refreshAll();
    toast('Photo added. If the preview shows your avatar instead, the link did not load.', 'success');
  }

  /**
   * Whether the interest vocabulary from seed-data.js is here. Without it the
   * stored interests cannot be recognised, shown or edited — and must not be
   * saved over either.
   * @returns {boolean}
   */
  function vocabularyLoaded() {
    const known = ZC.INTEREST_BY_SLUG;
    return !!known && typeof known === 'object' && Object.keys(known).length > 0;
  }

  /* ------------------------------------------------------------------------
     8. Location
     ------------------------------------------------------------------------ */

  /**
   * Fill the city picker from the bundled gazetteer.
   * @returns {void}
   */
  function buildCitySelect() {
    clearNode(refs.city);
    refs.city.appendChild(el('option', { text: 'Choose a city…', attrs: { value: '' } }));
    CITIES.forEach(function (city, index) {
      refs.city.appendChild(el('option', { text: city.label, attrs: { value: String(index) } }));
    });
  }

  /**
   * The city picker's value: the bundled city the label names, when the
   * coordinates in use are that city's, or '' for none.
   *
   * The label alone used to decide it, and typing in the label box never moves
   * the coordinates. So typing "Tokyo, JP" over a Portland location turned the
   * picker to Tokyo, JP while the coordinates stayed Portland's, and only the
   * status line under the box still said 45.52°N, 122.68°W; after a reload the
   * picker showed Tokyo, JP as the city chosen again. Saved, that is still the
   * label "Tokyo, JP" at Portland's coordinates, since the label is free text
   * and is saved as typed, and every deck measures from the coordinates: a
   * viewer in Tokyo with a 50 km radius has the account 7797 km away and never
   * sees it, and one in Portland sees a Tokyo, JP card 0 km away. What changed
   * is the picker, which names a city only while the coordinates in use are
   * that city's: it stays on "Choose a city…" until a city is picked from it,
   * which moves the coordinates there, or until the label is typed back to the
   * name of the city whose coordinates are in use. A position from "Use my
   * location" is no bundled city's coordinates either, so the picker shows
   * "Choose a city…" after it too, where it showed Portland, OR for a position
   * under a kilometre from Portland's centre.
   * @returns {string}
   */
  function citySelectValue() {
    const label = state.locationLabel.trim().toLowerCase();
    const coords = state.coords;
    let match = '';
    CITIES.forEach(function (city, index) {
      const here = !!coords && coords.lat === city.lat && coords.lng === city.lng;
      if (here && city.label.toLowerCase() === label) match = String(index);
    });
    return match;
  }

  /**
   * Select the bundled city the label names, when the coordinates in use are
   * that city's (see citySelectValue).
   * @returns {void}
   */
  function syncCitySelect() {
    refs.city.value = citySelectValue();
  }

  /**
   * Describe the stored coordinates under the label field.
   * @returns {void}
   */
  function updateLocationStatus() {
    if (!state.coords) {
      refs.locationStatus.textContent = 'No location set. Distance scoring falls back to neutral for everyone.';
      return;
    }
    refs.locationStatus.textContent = 'Using ' + formatCoords(state.coords.lat, state.coords.lng) +
      ' — city-level only, accurate to about a kilometre.';
  }

  /**
   * Apply a chosen city to the location fields.
   * @param {Object} city entry from CITIES
   * @returns {void}
   */
  function applyCity(city) {
    state.coords = { lat: city.lat, lng: city.lng };
    state.locationLabel = city.label;
    refs.location.value = city.label;
    setError('location', '');
    updateLocationStatus();
    refreshAll();
  }

  /**
   * Forget the location entirely.
   * @returns {void}
   */
  function clearLocation() {
    state.coords = null;
    state.locationLabel = '';
    refs.location.value = '';
    refs.city.value = '';
    setError('location', '');
    updateLocationStatus();
    refreshAll();
  }

  /**
   * Ask the browser where we are. Denial, timeouts and browsers without the
   * API all end in a plain sentence and a working city picker — never a dead
   * end and never a repeated prompt.
   * @returns {void}
   */
  function useMyLocation() {
    if (!navigator.geolocation || typeof navigator.geolocation.getCurrentPosition !== 'function') {
      refs.locationStatus.textContent = 'This browser will not share a location. Pick a city from the list instead.';
      toast('Location is not available in this browser.', 'warn');
      return;
    }

    setBusy(refs.locate, true, 'Locating…');
    refs.locationStatus.textContent = 'Asking your browser for a rough position…';

    navigator.geolocation.getCurrentPosition(function (position) {
      setBusy(refs.locate, false);
      const coords = position && position.coords ? position.coords : {};
      const lat = Number(coords.latitude);
      const lng = Number(coords.longitude);
      if (!isFinite(lat) || !isFinite(lng)) {
        refs.locationStatus.textContent = 'That position did not make sense. Pick a city from the list instead.';
        return;
      }

      // Rounded to two decimals (about a kilometre) before it is stored: the
      // app only ever needs a neighbourhood, never a doorstep.
      state.coords = { lat: Math.round(lat * 100) / 100, lng: Math.round(lng * 100) / 100 };

      const near = nearestCity(state.coords.lat, state.coords.lng);
      if (near && near.km <= 25) state.locationLabel = near.city.label;
      else if (near && near.km <= 120) state.locationLabel = 'Near ' + near.city.label;
      else state.locationLabel = formatCoords(state.coords.lat, state.coords.lng);

      refs.location.value = state.locationLabel;
      syncCitySelect();
      setError('location', '');
      updateLocationStatus();
      refreshAll();
      toast('Location set to ' + state.locationLabel + '.', 'success');
    }, function (error) {
      setBusy(refs.locate, false);
      const code = error && error.code;
      let message = 'Your browser could not work out where you are. Pick a city from the list instead.';
      if (code === 1) message = 'Location permission was declined — no problem. Pick a city from the list instead.';
      else if (code === 3) message = 'That took too long. Try again, or pick a city from the list.';
      refs.locationStatus.textContent = message;
      toast(message, 'warn');
    }, { enableHighAccuracy: false, timeout: 10000, maximumAge: 300000 });
  }

  /* ------------------------------------------------------------------------
     9. Live rendering: bio counter, sliders, hero, meter, preview
     ------------------------------------------------------------------------ */

  /** Keep the 500-character counter in step with the bio. */
  function updateBioCount() {
    const used = state.bio.length;
    refs.bioCount.textContent = used + ' / ' + BIO_MAX;
    refs.bioCount.classList.toggle('is-over', used > BIO_MAX);
  }

  /** Mirror each slider's value into its <output>. */
  function updateAxisOutputs() {
    AXES.forEach(function (axis) {
      const out = id('value-' + axis.key);
      if (out) out.textContent = String(state.personality[axis.key]);
    });
  }

  /**
   * Score the profile out of 100 and work out what is still missing.
   * @returns {{percent: number, missing: string[]}}
   */
  function completeness() {
    let percent = 0;
    const missing = [];
    COMPLETENESS.forEach(function (item) {
      if (item.test(state)) percent += item.weight;
      else missing.push(item.label);
    });
    return { percent: percent, missing: missing };
  }

  /** Paint the completeness meter and its "next up" hint. */
  function renderCompleteness() {
    const result = completeness();
    refs.completenessFill.style.setProperty('width', result.percent + '%');
    refs.completenessLabel.textContent = result.percent + '% complete';
    refs.completenessBar.setAttribute('aria-valuenow', String(result.percent));
    refs.completenessBar.setAttribute('aria-valuetext', result.percent + ' per cent complete');
    refs.completenessHint.textContent = result.missing.length
      ? 'Next: add ' + joinList(result.missing.slice(0, 2)) + '.'
      : 'Every section is filled in — the engine has plenty to work with.';
  }

  /** Paint the header card: photo, name, one line of facts, plan badge. */
  function renderHero() {
    // The photo sits right beside the name, so it stays decorative (alt="").
    setImage(refs.heroPhoto, state.photos[0] || '');
    // The name as the store will keep it, without the controls that set a
    // direction and with a space for each character that ends a paragraph or
    // separates segments of a line (ZC.util.withoutDirectionControls), and
    // not as the box holds it. Its direction is on an inline <span> (see
    // profile.html), and an inline isolate ends at the first U+2069 in its
    // text and at a paragraph's end, so what came after took the <p>'s
    // left-to-right: typed, "נועה" then U+2069 and " ל." read ". ל נועה" from
    // the right, U+2069 then "נועה ל." read ". נועה ל", and "נועה" then
    // U+2029 and " ל." read ". ל נועה", at 390x844 and at 1280x800. U+000B
    // and U+001F, which separate segments of a line, each took the <p>'s
    // left-to-right where it stood, and split the name in two there: "נועה"
    // then either and " ל." read "ל . נועה". A tab, the third of them, is
    // drawn here as a space, and moved nothing. With dir="auto" on the <p>,
    // these five read as written. "נועה" then U+2066 and " ל." read
    // "נועה . ל" either way, as did "Maya" then U+2067 and " O." from the
    // left, "Maya . O". Each still read so after Save, which leaves the box
    // as typed, until a reload drew the name the store kept; the U+000B and
    // the U+001F after a reload too, while the store kept them. Without the
    // controls, and with a space for each separator, each reads as written.
    // A name that shows nothing (ZC.util.visibleText) is no name here either:
    // typed as two U+200F, which the store keeps, the header drew nothing
    // where its name goes, at 390x844 and at 1280x800, where an empty box
    // draws "Your profile".
    const heroName = util.withoutDirectionControls(state.displayName).trim();
    refs.heroName.textContent = util.visibleText(heroName) ? heroName : 'Your profile';

    // The pronouns and the place are set apart in this line of ours
    // (ZC.util.isolate). With nothing around it, "תל אביב, Israel" read
    // "Israel , תל אביב" from the right, and Hebrew pronouns before it,
    // "היא/שלה", ran into it: the two were drawn in each other's place, at
    // 390x844 and at 1280x800. Set apart, the place leaves the pronouns as
    // written. Pronouns written right to left first and then in English,
    // "היא / she", read "she / היא" from the right with nothing around them,
    // at both sizes, as on the deck's card (see buildCard in dashboard.js).
    //
    // Each goes in as the store will keep it, as the name does, and only
    // when that is not empty. Tested as the box holds them, pronouns typed as
    // U+2069 alone, or U+2066 and U+2069, left an empty quote between two
    // dots, "31 years old ·  · Portland, OR", and U+001F alone a quote
    // holding a space, typed and after Save, until a reload drew what the
    // store kept, at 390x844 and at 1280x800. A place typed so left the same
    // at the end of the line. Nor do they go in when what is left shows
    // nothing (ZC.util.visibleText): pronouns typed as U+200F alone, which the
    // store keeps, left an empty quote between the dots, and a place so at the
    // end of the line, at both sizes.
    const bits = [];
    const age = util.ageFromBirthdate(state.birthdate);
    if (age !== null) bits.push(age + ' years old');
    const pronouns = util.withoutDirectionControls(state.pronouns).trim();
    if (util.visibleText(pronouns)) bits.push(util.isolate(pronouns));
    const place = util.withoutDirectionControls(state.locationLabel).trim();
    if (state.coords && util.visibleText(place)) bits.push(util.isolate(place));
    refs.heroMeta.textContent = bits.length ? bits.join(' · ') : 'Nothing filled in yet';
    renderPlanBadge();
  }

  /** Paint the header card's plan badge from the stored plan. */
  function renderPlanBadge() {
    const premium = !!(state.doc && state.doc.plan === 'premium');
    refs.heroBadge.classList.remove('hidden');
    refs.heroBadge.classList.toggle('badge-premium', premium);
    refs.heroBadge.textContent = premium ? 'Premium' : 'Free plan';
  }

  /**
   * Take up the plan of each newer copy of the account handed to this page,
   * such as the re-read another tab's plan switch has it make (app.js
   * `accountChanged`), and repaint the plan badge. The editor kept the plan
   * it loaded with, so after a switch in another tab its header went on
   * naming the old one. Only the plan is taken: the fields are the person's
   * own until they save, and nothing they may be typing is touched. No read.
   * @param {Object|null} doc UserDoc, or null once signed out
   * @returns {void}
   */
  function onAccountDoc(doc) {
    if (!doc || !state.doc || doc.uid !== state.uid || doc.plan === state.doc.plan) return;
    state.doc.plan = doc.plan;
    renderPlanBadge();
  }

  /**
   * Redraw the preview card — the same `.swipe-card` markup the deck uses, so
   * what you see here is what people swipe on.
   * @returns {void}
   */
  function renderPreview() {
    setImage(refs.previewPhoto, state.photos[0] || '');
    // The name as the store will keep it, as in the header (see renderHero).
    // Its <span> here is a flex item of .swipe-name, and so a block of its
    // own, where a U+2069 or a U+2029 in the name moved nothing. A control
    // that opens a direction of its own still ran to the end of the name:
    // typed, "נועה" then U+2066 and " ל." read "נועה . ל" from the right,
    // and "Maya" then U+2067 and " O." read "Maya . O" from the left, at
    // 390x844 and at 1280x800, while the name the store kept read as written
    // after a reload. A name that shows nothing is "Your name", as an empty
    // box's is, as in the header.
    const previewName = util.withoutDirectionControls(state.displayName).trim();
    refs.previewName.textContent = util.visibleText(previewName) ? previewName : 'Your name';

    const age = util.ageFromBirthdate(state.birthdate);
    refs.previewAge.textContent = state.showAge && age !== null ? String(age) : '';

    // Meta pills: pronouns, gender, place, plus honest notes about what you
    // have chosen to hide. The place is set apart from the pin in front of
    // it, as in the header (see renderHero): "📍 תל אביב, Israel" read the
    // place "Israel , תל אביב" from the right, at both sizes. The pronouns'
    // pill holds nothing but what you wrote, so it is drawn in its own
    // direction, as on the deck's card: "היא / she" read "she / היא" from
    // the right there, at both sizes. It holds them as the store will keep
    // them, as the name is: "היא" then U+2066 and " / she" read "היא she /"
    // from the right, and "she" then U+2067 and " / היא" read "she היא /"
    // from the left, at both sizes. Pronouns that are nothing but controls
    // are stored empty, and get no pill. Nor does a place that is nothing but
    // controls: typed as U+2069 alone, it drew "📍" and an empty quote, and as
    // U+001F alone "📍" and a quote holding a space, typed and after Save,
    // until a reload, at both sizes. Nor do pronouns or a place that show
    // nothing get one (ZC.util.visibleText): typed as U+200F alone, which the
    // store keeps, the pronouns drew an empty pill and the place "📍" and an
    // empty quote, at both sizes.
    clearNode(refs.previewMeta);
    const pronouns = util.withoutDirectionControls(state.pronouns).trim();
    if (util.visibleText(pronouns)) {
      refs.previewMeta.appendChild(el('span', { class: 'pill', text: pronouns, attrs: { dir: 'auto' } }));
    }
    const pills = [];
    pills.push(GENDERS[state.gender] || GENDERS.other);
    const place = util.withoutDirectionControls(state.locationLabel).trim();
    if (state.coords && util.visibleText(place)) pills.push('📍 ' + util.isolate(place));
    if (!state.showAge) pills.push('Age hidden');
    if (!state.showDistance) pills.push('Distance hidden');
    pills.forEach(function (text) {
      refs.previewMeta.appendChild(el('span', { class: 'pill', text: text }));
    });

    refs.previewBio.textContent = state.bio.trim() ||
      'Your bio goes here — a couple of sentences in your own voice.';

    clearNode(refs.previewTags);
    const lookup = ZC.INTEREST_BY_SLUG || {};
    state.interests.slice(0, PREVIEW_TAGS).forEach(function (slug) {
      const tag = lookup[slug] || { label: slug, emoji: '' };
      refs.previewTags.appendChild(el('span', { class: 'swipe-tag' }, [
        tag.emoji ? el('span', { text: tag.emoji, attrs: { 'aria-hidden': 'true' } }) : null,
        el('span', { text: tag.label || slug })
      ]));
    });
    const extra = state.interests.length - PREVIEW_TAGS;
    if (extra > 0) {
      refs.previewTags.appendChild(el('span', { class: 'swipe-tag', text: '+' + extra + ' more' }));
    }
  }

  /** Everything that has to follow a keystroke, in one call. */
  function refreshAll() {
    renderCompleteness();
    renderHero();
    renderPreview();
    markDirty();
  }

  /* ------------------------------------------------------------------------
     10. Validation
     ------------------------------------------------------------------------ */

  /**
   * Show or clear one field's inline error.
   * @param {string} key key from ERROR_FIELDS
   * @param {string} message message, or '' to clear
   * @returns {void}
   */
  function setError(key, message) {
    const map = ERROR_FIELDS[key];
    if (!map) return;
    const field = id(map.field);
    const error = id(map.error);
    const input = map.input ? id(map.input) : null;
    if (error) error.textContent = message || '';
    if (field) field.classList.toggle('has-error', !!message);
    if (input) {
      if (message) input.setAttribute('aria-invalid', 'true');
      else input.removeAttribute('aria-invalid');
    }
  }

  /** Clear every inline error at once. */
  function clearErrors() {
    ERROR_ORDER.forEach(function (key) { setError(key, ''); });
  }

  /**
   * What a save would say under the birthdate box about this value, or ''
   * when it would let it through.
   * @param {string} value 'YYYY-MM-DD', or '' for none
   * @returns {string}
   */
  function birthdateError(value) {
    if (!value) return 'Add your birthdate so your age can be shown and matched on.';
    const age = util.ageFromBirthdate(value);
    if (age === null) {
      // No age for a date in the past means one over 130 years back. A year
      // typed as two digits comes out of the box as 0008: read as 1908 it
      // was an age of 118, which passed and was saved, and read as written
      // it is one of these. It is a date, and its year is what is wrong.
      // Comparing with the box's min instead would turn away everyone aged
      // 120 but on the birthday itself, whom the age check lets in.
      const born = util.toDate(value);
      return born && born.getTime() < Date.now()
        ? 'Please check that year — it puts you over ' + MAX_AGE + '.'
        : 'That is not a date we can read. Use the date picker.';
    }
    if (age < MIN_AGE) return 'You have to be ' + MIN_AGE + ' or over to use this app.';
    if (age > MAX_AGE) return 'Please check that year — it puts you over ' + MAX_AGE + '.';
    return '';
  }

  /**
   * Check everything the Save button is about to write.
   * @returns {Object} map of field key to message; empty when the form is good
   */
  function validate() {
    const errors = {};
    const name = state.displayName.trim();

    // The least is counted on what of the name can be seen, as Settings
    // counts it (onSaveAccount in js/settings.js), and the most on what is
    // typed, as the box's maxlength counts.
    if (util.visibleText(name).length < NAME_MIN || name.length > NAME_MAX) {
      errors.name = 'Use a display name between ' + NAME_MIN + ' and ' + NAME_MAX + ' characters.';
    }

    const birthdate = birthdateError(state.birthdate);
    if (birthdate) errors.birthdate = birthdate;

    if (state.pronouns.trim().length > PRONOUN_MAX) {
      errors.pronouns = 'Pronouns are capped at ' + PRONOUN_MAX + ' characters.';
    }

    if (state.bio.length > BIO_MAX) {
      errors.bio = 'Your bio is ' + (state.bio.length - BIO_MAX) + ' characters over the ' + BIO_MAX + ' limit.';
    }

    if (state.interests.length > MAX_INTERESTS) {
      errors.interests = 'Pick at most ' + MAX_INTERESTS + ' interests.';
    }

    const label = state.locationLabel.trim();
    if (label.length > LABEL_MAX) {
      errors.location = 'Keep the location label under ' + LABEL_MAX + ' characters.';
    } else if (label && !state.coords) {
      // A label with no coordinates cannot be turned into a distance, so it
      // would silently do nothing.
      errors.location = 'Pick a city from the list, or use your location, so this label has coordinates behind it.';
    }

    if (state.photos.some(function (url) { return !/^https:\/\//i.test(url); })) {
      errors.photo = 'Every photo link has to start with https://.';
    } else if (state.photos.some(function (url) { return url.length > MAX_PHOTO_URL; })) {
      // addPhoto refuses these one at a time, so reaching here means the list
      // came from storage rather than from this form. Saying so beats letting
      // the save fail at the rules layer with nothing to point at.
      errors.photo = 'One of your photo links is over ' + MAX_PHOTO_URL + ' characters. Remove it to save.';
    }

    return errors;
  }

  /**
   * Paint a validation result and move focus to the first problem.
   * @param {Object} errors map from validate()
   * @returns {void}
   */
  function applyErrors(errors) {
    let focused = false;
    ERROR_ORDER.forEach(function (key) {
      const message = errors[key] || '';
      setError(key, message);
      if (!message || focused) return;
      focused = true;
      const map = ERROR_FIELDS[key];
      const target = map.input ? id(map.input) : id(map.field);
      if (target && typeof target.focus === 'function') target.focus();
      if (target && typeof target.scrollIntoView === 'function') {
        // Smooth scrolling is motion, so it follows the same preference the
        // stylesheet respects.
        const still = typeof window.matchMedia === 'function' &&
          window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        target.scrollIntoView({ block: 'center', behavior: still ? 'auto' : 'smooth' });
      }
    });
  }

  /* ------------------------------------------------------------------------
     11. Saving
     ------------------------------------------------------------------------ */

  /**
   * Build the patch ZC.store.updateUser merges into the user document: only
   * the fields that differ from the baseline, and the birthdate, which goes
   * with profileComplete (see below). This used to be every field the
   * editor had loaded, and the store's merge lets a patch win over whatever is
   * stored, so with this page open in one tab and a rename saved from Settings
   * in another, a save of the bio here wrote the old name back. A field left
   * out is `undefined`, which the store's merge skips, so it stays as stored.
   * @returns {Object} partial UserDoc
   */
  function buildPatch() {
    const send = fieldsToSend(snapshot());
    const has = function (key) { return send.indexOf(key) !== -1; };

    const personality = {};
    AXES.forEach(function (axis) {
      personality[axis.key] = Math.round(util.clamp(state.personality[axis.key], 0, 100));
    });

    // The label is the one in the box, an empty box included. An empty one used
    // to be filled in on the way out — the nearest bundled city, else the
    // coordinates — and nothing else on this page knew: the form, the live
    // preview and the unsaved-changes snapshot all held the empty box. So a label
    // somebody deleted was written straight back, was in the box again on their
    // next visit, and Discard after that save repainted from a stored document
    // the baseline had never seen, leaving "Unsaved changes." with nothing to
    // save. Picking a city and "Use my location" both fill the box, every bundled
    // profile carries a label, and the old save wrote one every time — so an
    // empty box beside coordinates is one somebody emptied. The rules accept an
    // empty label, and every card that shows a label leaves out an empty one.
    const location = state.coords
      ? { label: state.locationLabel.trim(), lat: state.coords.lat, lng: state.coords.lng }
      : null;

    // Reaching a valid save means the account has a name and a verified 18+
    // birthdate, which is exactly what requireProfile() waits for, so the save
    // that finishes a profile says so — and carries the birthdate and its age
    // with the flag, because the flag is a claim about them. Once the document
    // this page holds is complete, the flag is left out and the birthdate goes
    // only when it changed, like every other field. Sending them on every save
    // instead put this tab's birthdate back over one changed since in another.
    // A field left out stays as stored, and when users/{uid} is gone nothing is:
    // a save from an editor opened before the data was deleted builds the
    // document again from this patch and the signed-in account's uid, email and
    // name (missingUserBase in data-store.js), while the account itself still
    // exists; one deleted outright is not built again (confirmAccount there),
    // and its session ends instead. The flag used to go every time, so that
    // rebuilt document said profileComplete: true, which is all
    // requireProfile() reads, with no birthdate and no age, and discovery/{uid}
    // was published that way. Left out, the rebuilt document is incomplete,
    // and the next page load sends the person through onboarding to fill it.
    // The store builds none complete, whatever a save sends, so the save that
    // finishes a profile builds it incomplete too, and the save after it,
    // which sends the flag again, finishes it only once Firebase says the
    // account still exists (updateUser in data-store.js).
    const completing = !(state.doc && state.doc.profileComplete);
    const sendBirthdate = completing || has('birthdate');

    return {
      displayName: has('displayName') ? state.displayName.trim() : undefined,
      profileComplete: completing ? true : undefined,
      profile: {
        birthdate: sendBirthdate ? state.birthdate || null : undefined,
        age: sendBirthdate ? (state.birthdate ? util.ageFromBirthdate(state.birthdate) : null) : undefined,
        gender: has('gender') ? state.gender : undefined,
        pronouns: has('pronouns') ? state.pronouns.trim() : undefined,
        bio: has('bio') ? state.bio.trim() : undefined,
        photos: has('photos') ? state.photos.slice() : undefined,
        // Left out whenever the interest list did not load. Loading filters the
        // stored interests through that list, so without it `state.interests`
        // is empty — not because the person has none, but because nothing here
        // could recognise them — and writing it back erased every interest they
        // had, on a save of their bio, beside a form saying interests "cannot be
        // edited right now". Without the list there are no chips to change, so
        // the field cannot differ from the baseline either; the check stays so
        // that this never rests on that alone.
        interests: has('interests') && vocabularyLoaded() ? state.interests.slice() : undefined,
        personality: has('personality') ? personality : undefined,
        location: has('coords') ? location : undefined,
        showAge: has('showAge') ? !!state.showAge : undefined,
        showDistance: has('showDistance') ? !!state.showDistance : undefined
      }
    };
  }

  /**
   * Take a saved document as the new baseline. For the fields this save sent,
   * the baseline is the value sent, not the one the store returned. For every
   * other field it is the document as it now stands, which is not always what
   * this page loaded: a rename saved from Settings in another tab lands in
   * between. Those are taken into the form as well, unless they were edited
   * while the save was in flight, so that "Saved just now." is true of every
   * box on screen and Discard goes back to what is actually stored.
   *
   * Only the controls of the fields taken up are written, only where they
   * disagree with the state, as the pageshow handler does it, and no error is
   * cleared. Only the button that started a save is disabled while it is in
   * flight, so the person can be part-way through something else when it
   * lands. This used to repaint the whole form, which emptied a date typed
   * halfway — writing '' into one clears it, though it already reads as '' —
   * and wiped the error under a photo link that Add had just refused, leaving
   * the link in its box with nothing said about it.
   * @param {Object} sent the snapshot() the patch was built from
   * @param {Object} updated the UserDoc the store returned
   * @returns {void}
   */
  function rebase(sent, updated) {
    const send = fieldsToSend(sent);
    const fresh = fromDoc(updated);
    const stored = snapshot(fresh);
    const now = snapshot();
    const next = {};
    const moved = [];
    Object.keys(sent).forEach(function (key) {
      if (send.indexOf(key) !== -1) {
        next[key] = sent[key];
        return;
      }
      next[key] = stored[key];
      if (stored[key] !== baseline[key] && now[key] === baseline[key]) {
        state[key] = fresh[key];
        moved.push(key);
      }
    });
    baseline = next;

    const took = function (key) { return moved.indexOf(key) !== -1; };
    controlValues().forEach(function (entry) {
      if (took(entry[3]) && entry[0][entry[1]] !== entry[2]) entry[0][entry[1]] = entry[2];
    });
    if (took('interests')) applyInterestState();
    if (took('photos')) renderPhotos();
    if (took('bio')) updateBioCount();
    if (took('personality')) updateAxisOutputs();
    if (took('coords')) updateLocationStatus();
  }

  /**
   * Validate, then write the profile. Any failure leaves the form exactly as
   * it was, with the changes still in it.
   * @param {Object} [options] save options
   * @param {HTMLElement} [options.button] control to show the busy state on
   * @param {string} [options.busyLabel] label while saving
   * @param {string} [options.savedMessage] toast shown on success
   * @returns {Promise<boolean>} true when the write landed
   */
  async function save(options) {
    const opts = options || {};
    if (saving) return false;

    const errors = validate();
    if (Object.keys(errors).length) {
      applyErrors(errors);
      toast('Some fields need another look.', 'warn');
      return false;
    }
    clearErrors();

    const button = opts.button || refs.save;
    saving = true;
    setBusy(button, true, opts.busyLabel || 'Saving…');

    try {
      // The snapshot is taken with the patch, not after the write: nothing is
      // disabled while a save is in flight, so anything typed during the
      // round-trip is not in what was sent and must not be folded into the new
      // baseline — otherwise those keystrokes count as saved, Discard goes
      // dead and the unload guard stands down on edits nobody has stored.
      const sent = snapshot();
      const patch = buildPatch();
      const updated = await ZC.store.updateUser(state.uid, patch);
      if (updated) {
        state.doc = updated;
        rebase(sent, updated);
      } else {
        baseline = sent;
      }
      savedText = 'Saved just now.';
      refreshAll();
      // Let the rest of the app (nav, deck, matches) see the new document.
      if (ZC.auth && typeof ZC.auth.refresh === 'function') await ZC.auth.refresh();
      toast(opts.savedMessage || 'Profile saved.', 'success');
      return true;
    } catch (err) {
      console.warn('[zc.profile] Could not save the profile.', err);
      toast('Could not save your profile. Your changes are still here — try again.', 'error');
      return false;
    } finally {
      saving = false;
      setBusy(button, false);
    }
  }

  /**
   * Throw away unsaved edits and repaint from the last stored document.
   * @returns {Promise<void>}
   */
  async function discard() {
    if (!state.dirty) return;
    let confirmed = true;
    if (ZC.ui && typeof ZC.ui.confirm === 'function') {
      confirmed = await ZC.ui.confirm(
        'Your unsaved edits will be dropped and the form goes back to the last saved version.',
        { title: 'Discard changes?', confirmLabel: 'Discard', variant: 'danger' }
      );
    }
    if (!confirmed) return;
    readDoc(state.doc);
    paintForm();
    refreshAll();
    toast('Changes discarded.', 'info');
  }

  /**
   * Onboarding CTA: save, then head for the deck.
   * @returns {Promise<void>}
   */
  async function startMatching() {
    const ok = await save({
      button: refs.start,
      busyLabel: 'Saving…',
      savedMessage: 'Profile saved. Off you go.'
    });
    if (!ok) return;
    leaving = true;
    // Back to wherever they were headed before signing up — the auth page and
    // requireProfile both carry it as ?next= — and the deck otherwise. It used
    // to be the deck always, so a link to a conversation or the plans page was
    // lost the moment someone made an account to see it.
    window.location.href = ZC.auth && typeof ZC.auth.resolveNext === 'function'
      ? ZC.auth.resolveNext('dashboard.html')
      : 'dashboard.html';
  }

  /* ------------------------------------------------------------------------
     12. Wiring
     ------------------------------------------------------------------------ */

  /**
   * Swallow the repeats of a held Enter, so one press is one action. Holding a
   * key makes the operating system send its keydown again, many times a
   * second, with `repeat` set, and Chromium clicks a focused button again on
   * every repeat. That matters where this page hands the focus on to the next
   * button after the one pressed went away (renderPhotos, markDirty): the
   * repeats pressed it too. The deck swallows them the same way.
   * @param {KeyboardEvent} event keydown on a button
   * @returns {void}
   */
  function onePress(event) {
    if (event.repeat && event.key === 'Enter') event.preventDefault();
  }

  /**
   * Bind every control to the state. Called once, before the document loads,
   * so a slow network cannot leave a control dead.
   * @returns {void}
   */
  function wireControls() {
    refs.name.addEventListener('input', function () {
      state.displayName = refs.name.value;
      setError('name', '');
      refreshAll();
    });

    refs.birthdate.addEventListener('input', function () {
      state.birthdate = refs.birthdate.value;
      setError('birthdate', '');
      refreshAll();
    });
    // The 18+ guard is enforced on save; this also tells the date picker.
    refs.birthdate.setAttribute('max', isoYearsAgo(MIN_AGE));
    refs.birthdate.setAttribute('min', isoYearsAgo(MAX_AGE));

    refs.gender.addEventListener('change', function () {
      state.gender = GENDERS[refs.gender.value] ? refs.gender.value : 'other';
      refreshAll();
    });

    refs.pronouns.addEventListener('input', function () {
      state.pronouns = refs.pronouns.value;
      setError('pronouns', '');
      refreshAll();
    });

    refs.bio.addEventListener('input', function () {
      state.bio = refs.bio.value.slice(0, BIO_MAX);
      if (refs.bio.value.length > BIO_MAX) refs.bio.value = state.bio;
      setError('bio', '');
      updateBioCount();
      refreshAll();
    });

    AXES.forEach(function (axis) {
      const slider = id('range-' + axis.key);
      if (!slider) return;
      slider.addEventListener('input', function () {
        state.personality[axis.key] = Math.round(util.clamp(slider.value, 0, 100));
        updateAxisOutputs();
        refreshAll();
      });
    });

    refs.city.addEventListener('change', function () {
      // The placeholder's value is '', and `Number('')` is 0 — which is
      // CITIES[0], Portland. Choosing "Choose a city…" used to move the account
      // to Portland, OR, with nothing on screen saying so until the label
      // changed. '' means "no bundled city", the same thing `syncCitySelect`
      // means by it; it changes nothing, and the picker goes back to showing
      // the city the location actually is, if it is one. "Clear location" is
      // the way to clear.
      if (refs.city.value === '') {
        syncCitySelect();
        return;
      }
      const city = CITIES[Number(refs.city.value)];
      if (city) applyCity(city);
    });

    refs.location.addEventListener('input', function () {
      state.locationLabel = refs.location.value;
      setError('location', '');
      syncCitySelect();
      refreshAll();
    });

    refs.locate.addEventListener('click', useMyLocation);
    refs.clearLocation.addEventListener('click', clearLocation);

    refs.photoAdd.addEventListener('click', addPhoto);
    refs.photoInput.addEventListener('keydown', function (event) {
      // Enter inside the URL box adds the photo instead of submitting the form.
      if (event.key !== 'Enter') return;
      event.preventDefault();
      addPhoto();
    });
    // With the focus handed on, a held Enter on Remove photo 1 removed all
    // five photos, where it used to remove one; a sixth photo added with a
    // held Enter went with the five before it; and once the last photo was
    // gone, the repeats pressed Add photo, which asked for a link nobody had
    // tried to add.
    refs.photoGrid.addEventListener('keydown', onePress);
    refs.photoAdd.addEventListener('keydown', onePress);

    refs.showAge.addEventListener('change', function () {
      state.showAge = refs.showAge.checked;
      refreshAll();
    });
    refs.showDistance.addEventListener('change', function () {
      state.showDistance = refs.showDistance.checked;
      refreshAll();
    });

    refs.form.addEventListener('submit', function (event) {
      event.preventDefault();
      save();
    });
    refs.discard.addEventListener('click', discard);
    // And Discard confirmed with a held Enter went on to save the profile
    // once for every repeat, ten saves for ten repeats.
    refs.save.addEventListener('keydown', onePress);
    refs.start.addEventListener('click', startMatching);
    refs.retry.addEventListener('click', function () { load(); });

    // The unsaved-changes guard. Browsers show their own wording; all we can
    // do is ask for the prompt.
    window.addEventListener('beforeunload', function (event) {
      if (!state.dirty || saving || leaving) return;
      event.preventDefault();
      event.returnValue = '';
    });

    // The question is for the person leaving. auth.js and app.js say
    // `zc:leaving` just before the app itself leaves: for the sign-in page
    // when the account signed out or changed in another tab, and for the
    // landing page after this page's own Sign out. Either way the account the
    // edit was made as has gone, and asking held the way out at a "Leave
    // site?" prompt that, answered "Stay", kept the editor of an account no
    // longer here on screen.
    window.addEventListener('zc:leaving', function () { leaving = true; });

    // Back and Forward. Chromium puts the form's controls back the way they
    // were left — all but pronouns, which is autocomplete=off — after the
    // `load` event and before this one, and fires no input event. In demo mode
    // the form has been painted from the stored document by then, so the boxes
    // showed text the editor did not hold: "Everything here is saved." beside
    // an abandoned edit, and a Save that wrote the stored text and said "Saved
    // just now." over it. Each control is set back to the editor's state rather
    // than read into it, because a restored box is not always an edit: it can
    // be the name this page showed before a rename was saved in Settings, and
    // taking it up would save the old name back. Leaving an unsaved edit behind
    // is what the "Leave site?" prompt above asks about. The counters, slider
    // read-outs, preview and save line are drawn from the state, so they were
    // right all along and need nothing.
    //
    // Only the controls that disagree with the state are touched, and the
    // errors are left alone. This event ends every load, not only Back, and
    // this page's `load` waits for the person's photos, so they can be using
    // the editor before it: repainting the whole form here would wipe the
    // error a Save had just shown and a date typed halfway, which reads as ''
    // just as the state does. The photo link box comes back too and is left as
    // it is: nothing in it counts until Add. A page restored whole from the
    // back/forward cache kept its state along with its controls.
    window.addEventListener('pageshow', function (event) {
      // A page the back-forward cache restores is in use again. `leaving` was
      // set on its way out — by Start matching, or by `zc:leaving` — and, left
      // set, it would let every later edit go without the question.
      if (event.persisted) leaving = false;
      if (event.persisted || !painted) return;
      controlValues().forEach(function (entry) {
        if (entry[0][entry[1]] !== entry[2]) entry[0][entry[1]] = entry[2];
      });
    });
  }

  /**
   * Two columns with a sticky preview once the viewport can take it. Done
   * from script because the design system has no two-column profile class.
   * Not because of the CSP: the shipped `style-src 'self' 'unsafe-inline'`
   * allows style attributes. These are CSSOM writes, which `style-src` does not
   * govern at all, so they would keep working if 'unsafe-inline' were dropped.
   * @returns {void}
   */
  function applyLayout() {
    if (typeof window.matchMedia !== 'function') return;
    const wide = window.matchMedia(WIDE_QUERY).matches;
    const layout = refs.layout;
    const pane = refs.previewPane;

    if (wide) {
      layout.style.setProperty('display', 'grid');
      layout.style.setProperty('grid-template-columns', 'minmax(0, 1fr) minmax(0, 360px)');
      layout.style.setProperty('align-items', 'start');
      pane.style.setProperty('position', 'sticky');
      // Clear of the sticky top bar.
      pane.style.setProperty('top', 'calc(64px + var(--space-4))');
      return;
    }

    ['display', 'grid-template-columns', 'align-items'].forEach(function (prop) {
      layout.style.removeProperty(prop);
    });
    ['position', 'top'].forEach(function (prop) { pane.style.removeProperty(prop); });
  }

  /** Let the photo URL box share its row with the Add button. */
  function stretchPhotoRow() {
    refs.photoInput.style.setProperty('flex', '1 1 220px');
    refs.photoInput.style.setProperty('width', 'auto');
  }

  /** Switch the page over to its first-run wording. */
  function applyOnboarding() {
    if (!onboarding) return;
    refs.onboardingPill.classList.remove('hidden');
    refs.onboardingHead.classList.remove('hidden');
    refs.pageTitle.textContent = 'Set up your profile';
    refs.pageSub.textContent =
      'A name and a birthdate are all that is required. The more you add, the more the ' +
      'matching engine has to explain itself with.';
    refs.start.classList.remove('hidden');
    // Two primary buttons would compete; Save steps back during onboarding.
    refs.save.classList.remove('btn-primary');
    refs.save.classList.add('btn-secondary');
  }

  /* ------------------------------------------------------------------------
     13. Loading and boot
     ------------------------------------------------------------------------ */

  /** Show the skeletons while the document is on its way. */
  function showLoading() {
    refs.loading.classList.remove('hidden');
    refs.loading.setAttribute('aria-busy', 'true');
    refs.error.classList.add('hidden');
    refs.main.classList.add('hidden');
  }

  /** Reveal the editor. */
  function showEditor() {
    refs.loading.classList.add('hidden');
    refs.loading.setAttribute('aria-busy', 'false');
    refs.error.classList.add('hidden');
    refs.main.classList.remove('hidden');
  }

  /**
   * Show the load-failure state.
   * @param {string} message what went wrong, in plain words
   * @returns {void}
   */
  function showError(message) {
    refs.loading.classList.add('hidden');
    refs.loading.setAttribute('aria-busy', 'false');
    refs.main.classList.add('hidden');
    refs.errorText.textContent = message;
    refs.error.classList.remove('hidden');
  }

  /**
   * Fetch the freshest copy of the user document and fill the editor with it.
   * @returns {Promise<void>}
   */
  async function load() {
    showLoading();
    try {
      const doc = await ZC.store.getUser(state.uid);
      if (!doc) {
        showError('We could not find your profile document. Signing out and back in usually fixes it.');
        return;
      }
      readDoc(doc);
      paintForm();
      painted = true;
      baseline = snapshot();
      savedText = 'Everything here is saved.';
      markDirty();
      renderCompleteness();
      renderHero();
      renderPreview();
      showEditor();
      applyLayout();
    } catch (err) {
      console.warn('[zc.profile] Could not load the profile.', err);
      showError('We could not load your profile. Check your connection and try again.');
    }
  }

  /**
   * Boot: guard the page, build the parts that do not depend on data, then
   * load the document.
   * @returns {Promise<void>}
   */
  async function start() {
    try {
      buildInterestChips();
      buildCitySelect();
      stretchPhotoRow();
      wireControls();
      applyOnboarding();
      applyLayout();

      if (typeof window.matchMedia === 'function') {
        const query = window.matchMedia(WIDE_QUERY);
        if (typeof query.addEventListener === 'function') query.addEventListener('change', applyLayout);
        else if (typeof query.addListener === 'function') query.addListener(applyLayout);
      }

      // Signed-out visitors are sent to auth.html and this never resolves.
      const doc = await ZC.auth.requireAuth();
      state.uid = doc.uid;
      state.doc = doc;
      await load();
      if (typeof ZC.auth.onChange === 'function') ZC.auth.onChange(onAccountDoc);
    } catch (err) {
      console.error('[zc.profile] The profile editor failed to start.', err);
      showError('The profile editor could not start. Reloading the page usually clears it.');
    }
  }

  ZC.profile = {
    mounted: true,
    /** Re-read the stored profile and repaint the editor. @returns {Promise<void>} */
    reload: load,
    /** Save the form. @returns {Promise<boolean>} */
    save: save,
    /** Current completeness score. @returns {{percent:number, missing:string[]}} */
    completeness: completeness
  };

  // app.js resolves this once the DOM is parsed and auth has settled; without
  // it, fall back to the DOM alone.
  if (ZC.app && typeof ZC.app.onReady === 'function') ZC.app.onReady(function () { start(); });
  else if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { start(); }, { once: true });
  else start();
})();
