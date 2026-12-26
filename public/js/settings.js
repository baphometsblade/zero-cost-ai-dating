/* ==========================================================================
   Zero Cost AI Dating — settings
   Everything about an account that is not the profile itself: the display
   name, the discovery filters the matching engine reads, theme and
   notifications, the "bring your own Firebase project" panel, the reports the
   account has filed (with retraction), and the data tools (export, demo
   reset, delete).

   Reads and writes go through ZC.store, with one deliberate exception that is
   commented where it happens: deleting an account needs to remove the user
   document, which the store facade does not expose.
   ========================================================================== */
(function () {
  'use strict';

  window.ZC = window.ZC || {};
  const ZC = window.ZC;

  // This file is the settings page script; every other page has no such root.
  const root = document.getElementById('settings-page');
  if (!root) return;
  if (!ZC.util || typeof ZC.util.el !== 'function') {
    console.error('[zc] settings.js needs js/utils.js to be loaded first.');
    return;
  }
  // Tolerate being loaded twice.
  if (root.dataset.zcSettings === '1') return;
  root.dataset.zcSettings = '1';

  const util = ZC.util;
  const ui = ZC.ui || {};

  /* ------------------------------------------------------------------------
     1. Constants
     ------------------------------------------------------------------------ */

  const NAME_MIN = 2;
  const NAME_MAX = 40;
  const AGE_MIN = 18;
  const AGE_MAX = 100;
  const DISTANCE_MIN = 1;
  const DISTANCE_MAX = 500;          // the slider maximum reads "Anywhere"
  const DELETE_PHRASE = 'DELETE';
  // The most messages the export takes from one conversation: the newest ones.
  // In firebase mode every message is a document read, so this bounds the
  // messages half of one press of the button; the swipe history is read whole.
  // Measured against the emulator: 750 swipes and ten conversations of 40
  // messages cost 1,170 reads, and ten of 600 cost 5,780, of the 50,000 a day
  // the whole deployment shares, before the export read the account's own
  // document as well, which adds one to each. A conversation longer than this
  // is cut, and the file says so (see collectExport).
  const EXPORT_MESSAGE_LIMIT = 500;

  /** Where the Firebase override lives, mirroring firebase-config.js. */
  const OVERRIDE_KEY = (ZC.config && ZC.config.overrideKey) || 'zc.firebaseConfig';
  const REQUIRED_CONFIG_FIELDS = ['apiKey', 'authDomain', 'projectId', 'appId'];
  const OPTIONAL_CONFIG_FIELDS = ['storageBucket', 'messagingSenderId'];
  const PLACEHOLDER_RE = /^your-|^AIza\.\.\.|REPLACE_ME/i;

  /** Demo credentials are auth.js's key; account deletion has to clear it too. */
  const CREDENTIALS_KEY = 'zc.demo.credentials';

  // The accounts whose deletion this browser has begun and not seen finish,
  // by uid: noted as the purge begins and taken away once the sign-in has
  // gone too (see onDeleteAccount), so that a load of this page for one of
  // them says the deletion did not finish (see sayUnfinishedDeletion). In
  // localStorage, not sessionStorage: a tab reloaded or sent Back part-way
  // through a deletion keeps either, but one closed keeps only localStorage,
  // and iOS Safari, which shows no beforeunload prompt, lets a tab be closed,
  // as it lets one be reloaded or go Back, without asking (see holdThePage).
  // Every tab of the site shares it, so a Settings page loaded in another tab
  // while a deletion runs says it did not finish, which it has not yet.
  const DELETING_KEY = 'zc.deleting';

  const GENDERS = ['woman', 'man', 'nonbinary', 'other'];

  /* ------------------------------------------------------------------------
     2. DOM handles and small helpers
     ------------------------------------------------------------------------ */

  const dom = {
    accountForm: document.getElementById('account-form'),
    accountBadge: document.getElementById('account-badge'),
    accountStatus: document.getElementById('account-status'),
    email: document.getElementById('input-email'),
    nameField: document.getElementById('field-name'),
    nameInput: document.getElementById('input-name'),
    nameError: document.getElementById('error-name'),
    saveAccount: document.getElementById('save-account'),

    discoveryForm: document.getElementById('discovery-form'),
    interestedField: document.getElementById('field-interested'),
    interestedError: document.getElementById('error-interested'),
    ageMin: document.getElementById('age-min'),
    ageMax: document.getElementById('age-max'),
    ageValue: document.getElementById('age-value'),
    distance: document.getElementById('distance'),
    distanceValue: document.getElementById('distance-value'),
    discoverable: document.getElementById('switch-discoverable'),
    discoveryStatus: document.getElementById('discovery-status'),
    saveDiscovery: document.getElementById('save-discovery'),

    themeGroup: document.getElementById('theme-group'),
    notifications: document.getElementById('switch-notifications'),
    appearanceStatus: document.getElementById('appearance-status'),

    firebaseForm: document.getElementById('firebase-form'),
    firebaseMode: document.getElementById('firebase-mode'),
    firebaseField: document.getElementById('field-firebase'),
    firebaseInput: document.getElementById('firebase-config'),
    firebaseError: document.getElementById('error-firebase'),
    saveFirebase: document.getElementById('save-firebase'),
    resetFirebase: document.getElementById('reset-firebase'),

    reportsHeading: document.getElementById('reports-heading'),
    reportsStatus: document.getElementById('reports-status'),
    reportsList: document.getElementById('reports-list'),

    exportData: document.getElementById('export-data'),
    demoTools: document.getElementById('demo-tools'),
    resetDemo: document.getElementById('reset-demo'),
    signoutHint: document.getElementById('signout-hint'),
    deleteField: document.getElementById('field-delete'),
    deleteInput: document.getElementById('delete-confirm'),
    deleteError: document.getElementById('error-delete'),
    deleteButton: document.getElementById('delete-account')
  };

  /** The signed-in user document: the copy most recently handed to this page. */
  let me = null;

  /** Notification saves this page has started and not yet seen settle. */
  let notificationsSaving = 0;

  /** Notifications clicks so far, and whether the latest one's save failed. */
  let notificationsClicks = 0;
  let notificationsFailed = false;

  /** Theme saves this page has started and not yet seen settle. */
  let themeSaving = 0;

  /** Theme clicks so far, and whether the latest one's save failed. */
  let themeClicks = 0;
  let themeFailed = false;

  // Set once the page has begun to leave by itself: once the app has said it
  // is leaving (`zc:leaving`), and as this page starts a reload of its own (a
  // Firebase config saved or cleared, the demo reset) or goes to the landing
  // page after a deletion. The page asks nothing on its way out then (see
  // askIfUnsaved), and says nothing of a refused prompt (see onDeleteAccount).
  let leaving = false;

  // The discovery preferences as the form last showed them stored, field by
  // field, as discoveryFields() writes them: painted from the document on
  // load and after Back or Forward, and taken up again after every discovery
  // save. A save sends only the fields whose controls differ from it. It used
  // to send all of them, so a Settings tab opened before the profile was
  // paused in another tab put "Show me in other people's decks" back on with
  // a save of the distance alone. The two age handles are one field and go
  // together, so a range saved here never meets half of a range saved from
  // another tab.
  let discoveryBaseline = {};

  // The display name as the account card last showed it stored, as the box
  // holds it, trimmed: painted from the document on load and after Back or
  // Forward, and taken up again after a name save. A rename saved in another
  // tab is not painted here (onAccountDoc), so it does not count as an edit
  // made here (see askIfUnsaved).
  let nameBaseline = '';

  /**
   * Fire a toast when the overlay layer is present.
   * @param {string} message text to show
   * @param {'info'|'success'|'warn'|'error'} [kind='info'] tone
   * @param {number} [ms] lifetime, for messages that need longer to read
   * @returns {void}
   */
  function toast(message, kind, ms) {
    if (typeof ui.toast === 'function') ui.toast(message, kind || 'info', ms);
  }

  /**
   * Put a button into or out of its loading state.
   * @param {HTMLElement} button the control
   * @param {boolean} on whether work is running
   * @param {string} [label] text while busy
   * @returns {void}
   */
  function busy(button, on, label) {
    if (!button) return;
    if (typeof ui.setBusy === 'function') {
      ui.setBusy(button, on, label);
      return;
    }
    button.disabled = !!on;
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
   * Write a short confirmation into one of the section status lines.
   * @param {HTMLElement} node the live region
   * @param {string} message text to announce
   * @returns {void}
   */
  function setStatus(node, message) {
    if (node) node.textContent = message;
  }

  /**
   * Mark a field as invalid.
   * @param {HTMLElement} field the .field wrapper
   * @param {HTMLElement} error the .field-error node
   * @param {string} message what is wrong
   * @param {HTMLElement|HTMLElement[]} [input] control to flag with
   *   aria-invalid, or every control of a group whose error it is
   * @returns {void}
   */
  function setFieldError(field, error, message, input) {
    if (field) field.classList.add('has-error');
    if (error) error.textContent = message;
    (Array.isArray(input) ? input : [input]).forEach(function (control) {
      if (control) control.setAttribute('aria-invalid', 'true');
    });
  }

  /**
   * Clear a field's invalid state.
   * @param {HTMLElement} field the .field wrapper
   * @param {HTMLElement} error the .field-error node
   * @param {HTMLElement|HTMLElement[]} [input] control to unflag, or every
   *   control of a group
   * @returns {void}
   */
  function clearFieldError(field, error, input) {
    if (field) field.classList.remove('has-error');
    if (error) error.textContent = '';
    (Array.isArray(input) ? input : [input]).forEach(function (control) {
      if (control) control.removeAttribute('aria-invalid');
    });
  }

  /**
   * Persist a patch onto the signed-in user and keep the cached doc in step.
   * @param {Object} patch deep-merged into the user document
   * @returns {Promise<Object>} the updated UserDoc
   */
  async function saveUser(patch) {
    const updated = await ZC.store.updateUser(me.uid, patch);
    me = updated || me;
    // auth.js caches the doc for the nav and the guards; keep it honest.
    if (ZC.auth && typeof ZC.auth.refresh === 'function') {
      try {
        await ZC.auth.refresh();
      } catch (err) {
        console.warn('[zc] Settings saved but the cached profile did not refresh.', err);
      }
    }
    return me;
  }

  /* ------------------------------------------------------------------------
     3. Account
     ------------------------------------------------------------------------ */

  /**
   * Fill the account card from a user document.
   * @param {Object} doc UserDoc
   * @returns {void}
   */
  function fillAccount(doc) {
    dom.email.value = doc.email || '';
    dom.nameInput.value = doc.displayName || '';
    nameBaseline = dom.nameInput.value.trim();
    fillPlanBadge(doc);
  }

  /**
   * Name the account's plan on the account card.
   * @param {Object} doc UserDoc
   * @returns {void}
   */
  function fillPlanBadge(doc) {
    const premium = doc.plan === 'premium';
    dom.accountBadge.textContent = premium ? 'Premium (simulated)' : 'Free';
    dom.accountBadge.classList.toggle('badge-premium', premium);
  }

  /**
   * Validate and save the display name.
   * @param {Event} event the form submit
   * @returns {Promise<void>}
   */
  async function onSaveAccount(event) {
    event.preventDefault();
    clearFieldError(dom.nameField, dom.nameError, dom.nameInput);
    setStatus(dom.accountStatus, '');

    // The least is counted on what of the name can be seen
    // (ZC.util.visibleText), the most on what is typed, as the box's
    // maxlength counts. Typed as U+2069 and U+202E, a name was answered
    // "Saved." and "Display name updated.", and stored empty, as the store
    // keeps a name without its direction controls; two U+200F were saved as
    // typed, and drawn as nothing wherever the name is shown.
    const name = dom.nameInput.value.trim();
    if (util.visibleText(name).length < NAME_MIN || name.length > NAME_MAX) {
      setFieldError(dom.nameField, dom.nameError,
        'Use between ' + NAME_MIN + ' and ' + NAME_MAX + ' characters.', dom.nameInput);
      dom.nameInput.focus();
      return;
    }

    busy(dom.saveAccount, true, 'Saving…');
    try {
      await saveUser({ displayName: name });
      nameBaseline = name;
      setStatus(dom.accountStatus, 'Saved.');
      toast('Display name updated.', 'success');
    } catch (err) {
      console.error('[zc] Could not save the account details:', err);
      toast('Could not save that. Please try again.', 'error');
    } finally {
      busy(dom.saveAccount, false);
    }
  }

  /* ------------------------------------------------------------------------
     4. Discovery preferences
     ------------------------------------------------------------------------ */

  /**
   * Every "show me" checkbox, in document order.
   * @returns {HTMLInputElement[]}
   */
  function genderBoxes() {
    return util.$$('input[data-gender]', dom.interestedField);
  }

  /**
   * The genders currently ticked.
   * @returns {string[]} slugs from GENDERS
   */
  function selectedGenders() {
    return genderBoxes()
      .filter(function (box) { return box.checked; })
      .map(function (box) { return box.dataset.gender; });
  }

  /**
   * Repaint the age-range read-out.
   * @returns {void}
   */
  function renderAgeValue() {
    const min = Number(dom.ageMin.value);
    const max = Number(dom.ageMax.value);
    dom.ageValue.textContent = min === max ? min + ' only' : min + ' to ' + max;
  }

  /**
   * Repaint the distance read-out, where the maximum means "anywhere".
   * @returns {void}
   */
  function renderDistanceValue() {
    const km = Number(dom.distance.value);
    dom.distanceValue.textContent = km >= DISTANCE_MAX ? 'Anywhere' : 'Up to ' + km + ' km away';
  }

  /**
   * Keep the two age handles from crossing: whichever one moved wins, the
   * other is pushed along in front of it.
   * @param {'min'|'max'} moved which handle the person dragged
   * @returns {void}
   */
  function clampAgeHandles(moved) {
    const min = Number(dom.ageMin.value);
    const max = Number(dom.ageMax.value);
    if (min <= max) return;
    if (moved === 'min') dom.ageMax.value = String(min);
    else dom.ageMin.value = String(max);
  }

  /**
   * A stored number, or the default when it is missing or unusable.
   * @param {*} value stored preference
   * @param {number} fallback value to use instead
   * @returns {number}
   */
  function numberOr(value, fallback) {
    if (value === null || value === undefined || value === '') return fallback;
    const n = Number(value);
    return isFinite(n) ? n : fallback;
  }

  /**
   * The discovery preferences a user document holds, as the form shows them:
   * defaults for anything missing, numbers held to their sliders, and the
   * genders in the order of their boxes, which is the order a save writes.
   * @param {Object} doc UserDoc
   * @returns {{interestedIn:string[], ageMin:number, ageMax:number,
   *   maxDistanceKm:number, discoverable:boolean}}
   */
  function discoveryFrom(doc) {
    const prefs = doc.preferences || {};
    const wanted = Array.isArray(prefs.interestedIn) && prefs.interestedIn.length
      ? prefs.interestedIn
      : GENDERS.slice();
    const min = util.clamp(numberOr(prefs.ageMin, AGE_MIN), AGE_MIN, AGE_MAX);
    const max = util.clamp(numberOr(prefs.ageMax, AGE_MAX), AGE_MIN, AGE_MAX);
    return {
      interestedIn: genderBoxes()
        .map(function (box) { return box.dataset.gender; })
        .filter(function (gender) { return wanted.indexOf(gender) !== -1; }),
      ageMin: Math.round(Math.min(min, max)),
      ageMax: Math.round(Math.max(min, max)),
      maxDistanceKm: Math.round(
        util.clamp(numberOr(prefs.maxDistanceKm, DISTANCE_MAX), DISTANCE_MIN, DISTANCE_MAX)
      ),
      discoverable: prefs.discoverable !== false
    };
  }

  /**
   * The discovery preferences on screen, as a save writes them.
   * @returns {{interestedIn:string[], ageMin:number, ageMax:number,
   *   maxDistanceKm:number, discoverable:boolean}}
   */
  function discoveryValues() {
    const ageMin = Math.round(util.clamp(dom.ageMin.value, AGE_MIN, AGE_MAX));
    const ageMax = Math.round(util.clamp(dom.ageMax.value, AGE_MIN, AGE_MAX));
    return {
      interestedIn: selectedGenders(),
      ageMin: Math.min(ageMin, ageMax),
      ageMax: Math.max(ageMin, ageMax),
      maxDistanceKm: Math.round(util.clamp(dom.distance.value, DISTANCE_MIN, DISTANCE_MAX)),
      discoverable: !!dom.discoverable.checked
    };
  }

  /**
   * A stable string for each field a discovery save can send, which is how a
   * save tells the fields that changed from the baseline.
   * @param {Object} values a discoveryFrom() or discoveryValues()
   * @returns {Object} field name to JSON string
   */
  function discoveryFields(values) {
    return {
      interestedIn: JSON.stringify(values.interestedIn),
      age: JSON.stringify([values.ageMin, values.ageMax]),
      maxDistanceKm: JSON.stringify(values.maxDistanceKm),
      discoverable: JSON.stringify(values.discoverable)
    };
  }

  /**
   * Fill the discovery card from a user document, and take what it holds as
   * the baseline a save compares against.
   * @param {Object} doc UserDoc
   * @param {string[]} [keep] fields whose controls are left as they are
   * @returns {void}
   */
  function fillDiscovery(doc, keep) {
    const values = discoveryFrom(doc);
    const paint = function (field) { return !keep || keep.indexOf(field) === -1; };
    if (paint('interestedIn')) {
      genderBoxes().forEach(function (box) {
        box.checked = values.interestedIn.indexOf(box.dataset.gender) !== -1;
      });
    }
    if (paint('age')) {
      dom.ageMin.value = String(values.ageMin);
      dom.ageMax.value = String(values.ageMax);
      renderAgeValue();
    }
    if (paint('maxDistanceKm')) {
      dom.distance.value = String(values.maxDistanceKm);
      renderDistanceValue();
    }
    if (paint('discoverable')) dom.discoverable.checked = values.discoverable;
    discoveryBaseline = discoveryFields(values);
  }

  /**
   * Validate and save the discovery filters: the ones changed on this page,
   * which are the ones that differ from the baseline.
   * @param {Event} event the form submit
   * @returns {Promise<void>}
   */
  async function onSaveDiscovery(event) {
    event.preventDefault();
    clearFieldError(dom.interestedField, dom.interestedError, genderBoxes());
    setStatus(dom.discoveryStatus, '');

    if (!selectedGenders().length) {
      // The error belongs to the group, so every box is marked invalid, and
      // each box names the error as its description in settings.html, as the
      // page's other fields name theirs. Neither used to be done. The focus
      // landed on the first box, and Chromium 158's accessibility tree gave it
      // the name "Women", no description and invalid "false", and the "Show
      // me" group no description either, while no live region was written
      // to: nothing a screen reader reads said why the focus had moved, or
      // that the save had been refused.
      setFieldError(dom.interestedField, dom.interestedError,
        'Pick at least one — otherwise your deck has nobody in it.', genderBoxes());
      genderBoxes()[0].focus();
      return;
    }

    const values = discoveryValues();
    const fields = discoveryFields(values);
    const has = function (field) { return fields[field] !== discoveryBaseline[field]; };

    busy(dom.saveDiscovery, true, 'Saving…');
    try {
      // A field left out is `undefined`, which the store's merge skips, so it
      // stays as stored, including a pause saved from another tab.
      await saveUser({
        preferences: {
          interestedIn: has('interestedIn') ? values.interestedIn : undefined,
          ageMin: has('age') ? values.ageMin : undefined,
          ageMax: has('age') ? values.ageMax : undefined,
          maxDistanceKm: has('maxDistanceKm') ? values.maxDistanceKm : undefined,
          discoverable: has('discoverable') ? values.discoverable : undefined
        }
      });
      // The form now shows the stored preferences, so a pause saved in another
      // tab is on screen here too, and the next save compares against them.
      // Only the Save button is disabled while a save is out, so a control
      // changed in the meantime is left where it was moved, and goes with the
      // next save.
      const now = discoveryFields(discoveryValues());
      fillDiscovery(me, Object.keys(now).filter(function (field) { return now[field] !== fields[field]; }));
      setStatus(dom.discoveryStatus, 'Saved. Your deck reranks on its next load.');
      toast('Discovery preferences saved.', 'success');
    } catch (err) {
      console.error('[zc] Could not save the discovery preferences:', err);
      toast('Could not save those preferences. Please try again.', 'error');
    } finally {
      busy(dom.saveDiscovery, false);
    }
  }

  /* ------------------------------------------------------------------------
     5. Appearance and notifications
     ------------------------------------------------------------------------ */

  /**
   * Every theme radio on the page.
   * @returns {HTMLInputElement[]}
   */
  function themeRadios() {
    return util.$$('input[name="theme"]', dom.themeGroup);
  }

  /**
   * Tick the matching radio and mark its chip. The chip styling also works via
   * `:has()`, but the class keeps older engines correct.
   * @param {'system'|'light'|'dark'} value theme preference
   * @returns {void}
   */
  function markThemeChoice(value) {
    themeRadios().forEach(function (radio) {
      const on = radio.value === value;
      radio.checked = on;
      if (radio.parentNode && radio.parentNode.classList) {
        radio.parentNode.classList.toggle('is-selected', on);
      }
    });
  }

  /**
   * The theme a user document holds, as the radios show it.
   * @param {Object} doc UserDoc
   * @returns {'system'|'light'|'dark'} theme preference
   */
  function themeOf(doc) {
    return (doc.preferences && doc.preferences.theme) || 'system';
  }

  /**
   * The theme whose radio is ticked.
   * @returns {'system'|'light'|'dark'|null} its value, or null when none is
   *   ticked
   */
  function chosenTheme() {
    const ticked = themeRadios().filter(function (radio) { return radio.checked; })[0];
    return ticked ? ticked.value : null;
  }

  /**
   * Apply a theme immediately, then persist it to the profile.
   * @param {'system'|'light'|'dark'} value theme preference
   * @returns {Promise<void>}
   */
  async function onThemeChange(value) {
    // Live first: the page must react before any storage round-trip.
    const applied = (ZC.app && typeof ZC.app.applyTheme === 'function')
      ? ZC.app.applyTheme(value)
      : value;
    markThemeChoice(applied);
    setStatus(dom.appearanceStatus, 'Theme set to ' + applied + '.');
    themeClicks += 1;
    const click = themeClicks;
    themeSaving += 1;
    try {
      await saveUser({ preferences: { theme: applied } });
      if (click === themeClicks) themeFailed = false;
      // The other open tabs re-read the account and app.js there applies the
      // theme of the copy, as it does on every page: one read of users/{uid}
      // in each per change, as a notifications or plan switch costs. They
      // used to keep the old theme until some other save made them re-read.
      // Following the 'zc.theme' key app.js writes would cost no read, but
      // it would move the page and not the tab's copy, and every copy a tab
      // takes up is put on the page and written back to that key: a re-read
      // started there before this save landed would put the old theme back
      // on every tab, this one included.
      if (ZC.app && typeof ZC.app.accountChanged === 'function') ZC.app.accountChanged();
    } catch (err) {
      console.warn('[zc] Could not save the theme to the profile.', err);
      if (click === themeClicks) themeFailed = true;
    } finally {
      themeSaving -= 1;
      // Decided once this page's last theme save has settled, from the latest
      // click's outcome: each save deciding for itself when it failed missed
      // two clicks out at once, the second refused first and the first saved
      // after it, which left the page on the second, never saved.
      if (themeSaving === 0 && themeFailed) putThemeBack();
    }
  }

  /**
   * Put back the theme the profile has, as the notifications switch puts
   * itself back, once the latest theme click's save has failed and none is
   * left out. Left on, the clicked theme lasted only until this page took up
   * a copy of the account again, a reload included, beside a line saying it
   * was "applied in this browser"; and the next page load painted it first,
   * from the choice app.js had stored, before the account's copy turned the
   * page back. The profile's theme is read off the copy this page holds by
   * now, which an earlier click's save that went through has updated.
   * @returns {void}
   */
  function putThemeBack() {
    themeFailed = false;
    const saved = themeOf(me);
    const back = (ZC.app && typeof ZC.app.applyTheme === 'function') ? ZC.app.applyTheme(saved) : saved;
    markThemeChoice(back);
    setStatus(dom.appearanceStatus, 'Could not save that, so the theme is still ' + back + '.');
  }

  /**
   * Show the theme a copy of the account handed to this page holds, which
   * app.js puts on the page from the same copy (applyAuthState). It does
   * nothing when the radios already show it. The radios were painted
   * once, from the copy the page loaded with: after a re-read that another
   * tab's change had asked for, the page turned dark beside a Light radio
   * still ticked, and picking Light did nothing, because a radio already
   * ticked fires no change.
   * @param {Object} doc UserDoc
   * @returns {void}
   */
  function fillTheme(doc) {
    // A copy read while one of this page's own theme saves is out can be
    // from before that save, and painting it would put the radios back under
    // the click being saved. app.js puts the copy's theme on the page all
    // the same, and in demo mode it hears each copy after this page does, so
    // the theme being saved goes back on once every listener has had this
    // one: in a microtask, which runs before anything is drawn. When the save
    // settles, the page and its radios show the theme that was clicked if it
    // was saved, and the profile's if it was not (onThemeChange).
    if (themeSaving > 0) {
      Promise.resolve().then(function () {
        const chosen = chosenTheme();
        if (chosen && ZC.app && typeof ZC.app.applyTheme === 'function') ZC.app.applyTheme(chosen);
      });
      return;
    }
    const theme = themeOf(doc);
    if (chosenTheme() === theme) return;
    markThemeChoice(theme);
    // And the line beside them says so, as it does after a change made here.
    setStatus(dom.appearanceStatus, 'Theme set to ' + theme + '.');
  }

  /**
   * Whether a user document has in-app notifications on, which is the
   * default: only a stored `false` turns them off.
   * @param {Object} doc UserDoc
   * @returns {boolean}
   */
  function notificationsOn(doc) {
    return !(doc.preferences && doc.preferences.notifications === false);
  }

  /**
   * Persist the notifications toggle.
   * @param {boolean} enabled new state
   * @returns {Promise<void>}
   */
  async function onNotificationsChange(enabled) {
    setStatus(dom.appearanceStatus, enabled ? 'In-app notifications on.' : 'In-app notifications off.');
    notificationsClicks += 1;
    const click = notificationsClicks;
    notificationsSaving += 1;
    try {
      await saveUser({ preferences: { notifications: !!enabled } });
      if (click === notificationsClicks) notificationsFailed = false;
      // saveUser re-read the document for this tab's own badge; this has the
      // other open tabs of this browser re-read it for theirs.
      if (ZC.app && typeof ZC.app.accountChanged === 'function') ZC.app.accountChanged();
    } catch (err) {
      console.error('[zc] Could not save the notification preference:', err);
      if (click === notificationsClicks) notificationsFailed = true;
    } finally {
      notificationsSaving -= 1;
      // Decided once this page's last notifications save has settled, from
      // the latest click's outcome, as the theme's is. Each failed save put
      // the switch back from its own click alone. Turned off and back on with
      // both saves failing, the first one first, which is the order two saves
      // made with no connection failed in firebase mode, the second turned
      // the switch off and said notifications were "still off" while they
      // were stored on.
      if (notificationsSaving === 0 && notificationsFailed) putNotificationsBack();
    }
  }

  /**
   * Put the switch back where the stored value says it should be — and the
   * status line with it — once the latest notifications click's save has
   * failed and none is left out. The line had already announced the change,
   * and unlike the toast it stays on the page, so leaving it alone kept
   * stating a setting the switch beside it no longer showed. The stored value
   * is read off the copy this page holds by now, which an earlier click's
   * save that went through has updated. The toast is raised here too:
   * raised by each failed save, it asked for a click to be tried again after
   * a later click had replaced it and been saved.
   * @returns {void}
   */
  function putNotificationsBack() {
    notificationsFailed = false;
    const on = notificationsOn(me);
    dom.notifications.checked = on;
    setStatus(dom.appearanceStatus,
      'Could not save that, so in-app notifications are still ' + (on ? 'on' : 'off') + '.');
    toast('Could not save that preference. Please try again.', 'error');
  }

  /**
   * Take up each copy of the account's document handed to this page: the one
   * it painted with (handed over again as this subscribes, which changes
   * nothing), the re-read after a save here, or the one after another tab of
   * this browser announced a change (app.js `accountChanged`).
   * Settings painted from the copy it loaded with and kept it, so after the
   * notifications switch went off in another tab, the switch here still read
   * "on", the account card kept the plan the page loaded with after a switch
   * on the plans page, and the theme radios kept the theme it loaded with
   * after app.js had applied another (fillTheme). Those three are repainted.
   * The name and the discovery filters have a Save button and may hold an
   * edit not saved yet, and their own saves take up what is stored.
   * @param {Object|null} doc UserDoc, or null once signed out
   * @returns {void}
   */
  function onAccountDoc(doc) {
    if (!doc || !me || doc.uid !== me.uid) return;
    me = doc;
    fillPlanBadge(doc);
    fillTheme(doc);
    // A copy read while this tab's own switch is still saving can be from
    // before that save, and painting it would put the switch back under the
    // click that is being saved. When its last save settles, the switch shows
    // the latest click if that one was saved (onNotificationsChange). If it
    // was not, it shows the value in the copy of the account this page holds
    // by then (putNotificationsBack), which is what the page last read: this
    // page's own saves have it read the account again, and so does a theme,
    // notifications or plan change or a demo reset made in another tab of
    // this browser (app.js accountChanged), but a change made on another
    // device since then is not in it, because no such ping reaches this page
    // from there.
    if (notificationsSaving > 0) return;
    const on = notificationsOn(doc);
    if (dom.notifications.checked === on) return;
    dom.notifications.checked = on;
    // And the line beside it says so, as it does after a change made here:
    // left alone, it could go on announcing the state the switch has left.
    setStatus(dom.appearanceStatus, on ? 'In-app notifications on.' : 'In-app notifications off.');
  }

  /* ------------------------------------------------------------------------
     6. Bring your own Firebase project
     ------------------------------------------------------------------------ */

  /**
   * Read the stored override, if this browser has one.
   * @returns {Object|null} parsed config or null
   */
  function readOverride() {
    let raw = null;
    try {
      raw = window.localStorage.getItem(OVERRIDE_KEY);
    } catch (err) {
      return null;
    }
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw);
      return (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) ? parsed : null;
    } catch (err) {
      return null;
    }
  }

  /**
   * Describe the mode this browser is in, and pre-fill the textarea with the
   * stored override so it can be edited rather than retyped.
   * @returns {void}
   */
  function renderFirebaseState() {
    const override = readOverride();
    const live = ZC.config || {};
    const projectId = (live.firebase && live.firebase.projectId) || '';

    if (live.mode === 'firebase') {
      dom.firebaseMode.textContent = 'Connected to the Firebase project “' + projectId + '”' +
        (override ? ', using the config saved in this browser.' : ', using the config baked into js/firebase-config.js.');
    } else if (override) {
      dom.firebaseMode.textContent =
        'A config is saved in this browser, but the app is still in demo mode — reload the page, and check the project details below if it stays in demo mode.';
    } else {
      dom.firebaseMode.textContent =
        'Demo mode: no Firebase project is configured, so accounts, swipes, matches and messages live in this browser only.';
    }

    if (override && !dom.firebaseInput.value) {
      dom.firebaseInput.value = JSON.stringify(override, null, 2);
    }
    dom.resetFirebase.disabled = !override;
  }

  /**
   * Validate a pasted config.
   * @param {string} text raw textarea contents
   * @returns {{ok:boolean, config?:Object, error?:string}}
   */
  function parseConfig(text) {
    const raw = String(text || '').trim();
    if (!raw) return { ok: false, error: 'Paste the config JSON from your Firebase console first.' };

    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      return {
        ok: false,
        error: 'That is not valid JSON. Every key and every value needs double quotes, and there can be no trailing comma — for example {"apiKey": "…", "projectId": "…"}.'
      };
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, error: 'The config has to be a JSON object wrapped in { }.' };
    }

    // Required keys first, so the message names the one that is missing.
    const missing = REQUIRED_CONFIG_FIELDS.filter(function (key) {
      return typeof parsed[key] !== 'string' || !parsed[key].trim();
    });
    if (missing.length) {
      return { ok: false, error: 'Missing or empty: ' + missing.join(', ') + '.' };
    }
    if (PLACEHOLDER_RE.test(parsed.apiKey.trim())) {
      return { ok: false, error: 'That apiKey is still a placeholder. Copy the real one from your Firebase console.' };
    }
    if (parsed.projectId.trim().indexOf('your-') === 0) {
      return { ok: false, error: 'That projectId is still a placeholder. Copy the real one from your Firebase console.' };
    }

    // Keep only the fields the app uses, so nothing unexpected is stored.
    const config = {};
    REQUIRED_CONFIG_FIELDS.concat(OPTIONAL_CONFIG_FIELDS).forEach(function (key) {
      if (typeof parsed[key] === 'string' && parsed[key].trim()) config[key] = parsed[key].trim();
    });
    return { ok: true, config: config };
  }

  /**
   * Validate, store and reload with the pasted config.
   * @param {Event} event the form submit
   * @returns {void}
   */
  function onSaveFirebase(event) {
    event.preventDefault();
    clearFieldError(dom.firebaseField, dom.firebaseError, dom.firebaseInput);

    const result = parseConfig(dom.firebaseInput.value);
    if (!result.ok) {
      setFieldError(dom.firebaseField, dom.firebaseError, result.error, dom.firebaseInput);
      dom.firebaseInput.focus();
      return;
    }

    try {
      window.localStorage.setItem(OVERRIDE_KEY, JSON.stringify(result.config));
    } catch (err) {
      console.error('[zc] Could not store the Firebase config:', err);
      setFieldError(dom.firebaseField, dom.firebaseError,
        'This browser refused to save the config — storage may be full or blocked.', dom.firebaseInput);
      return;
    }

    toast('Config saved. Reloading to connect to “' + result.config.projectId + '”…', 'success');
    busy(dom.saveFirebase, true, 'Reloading…');
    leaving = true;
    // A page reload is the only way to re-run firebase-config.js.
    window.setTimeout(function () { window.location.reload(); }, 700);
  }

  /**
   * Drop the stored config and go back to demo mode.
   * @returns {Promise<void>}
   */
  async function onResetFirebase() {
    if (!readOverride()) {
      toast('There is no saved config in this browser.', 'info');
      return;
    }
    const ok = typeof ui.confirm === 'function'
      ? await ui.confirm(
        'This removes the Firebase config saved in this browser and reloads the app in demo mode.\nYour Firebase project is untouched — nothing is deleted from it — but anything created while in demo mode stays in this browser only.',
        { title: 'Go back to demo mode?', confirmLabel: 'Reset and reload', variant: 'danger' }
      )
      : true;
    if (!ok) return;

    try {
      window.localStorage.removeItem(OVERRIDE_KEY);
    } catch (err) {
      console.warn('[zc] Could not clear the Firebase config.', err);
    }
    dom.firebaseInput.value = '';
    toast('Config cleared. Reloading in demo mode…', 'success');
    busy(dom.resetFirebase, true, 'Reloading…');
    leaving = true;
    window.setTimeout(function () { window.location.reload(); }, 700);
  }

  /* ------------------------------------------------------------------------
     7. Your reports
     ------------------------------------------------------------------------ */

  /**
   * The human label for a report reason slug, from the store's closed list.
   * @param {string} slug reason slug as stored on the report
   * @returns {string} the UI label, or a neutral fallback for unknown slugs
   */
  function reasonLabel(slug) {
    const reasons = (ZC.store && ZC.store.REPORT_REASONS) || [];
    for (let i = 0; i < reasons.length; i += 1) {
      if (reasons[i].slug === slug) return reasons[i].label;
    }
    return 'Reported';
  }

  // Which report each Retract button takes back, for renderReports.
  const retractAbout = new WeakMap();

  /**
   * Build one list row for a filed report: who, why, when, and the button
   * that takes it back. Every string here is user-authored or derived from
   * user input, so it all goes through el({text}).
   * @param {Object} report ReportDoc
   * @param {string} name the subject's display name (already resolved)
   * @returns {HTMLElement} the <li>
   */
  function reportRow(report, name) {
    const meta = reasonLabel(report.reason) + ' · ' + (util.timeAgo(report.createdAt) || 'some time ago');
    // The name is drawn in its own direction, and the detail the row quotes
    // is set apart (ZC.util.isolate). With the page's left-to-right, the name
    // "נועה ל." had its period drawn first, at its right, where its reader
    // starts, and "אני אוהבת jazz וגם קפה!" as the detail read from its "!"
    // and its last clause, at 390x844 and at 1280x800. The direction is on an
    // inline <span> in the <strong>, which this column (.stack, a flex
    // column) makes a block: on the <strong>, the name was lined up on the
    // side its direction starts on, x=223-274 at 1280x800 with its meta line
    // at 129, and 135-186 against 41 at 390x844, out of line with the English
    // name in the next row. In the span it starts where its meta line does.
    // In the span, U+000B and U+001F, which separate segments of a line, took
    // the <strong>'s left-to-right where they stood, and split the name in
    // two there: stored with either, "נועה ל." read "ל . נועה" from the
    // right, at both sizes, where on the <strong> it read as written. The
    // store reads a name with a space for each, as it does for each character
    // that ends a paragraph (normalizeUser in data-store.js), so neither
    // reaches this row. A name with no space to break at is broken at the
    // list's edge (.wrap-anywhere in style.css): 40 "W" ran to x=719 at
    // 390x844, and the page with it.
    const body = util.el('div', { class: 'stack stack-sm' }, [
      util.el('strong', { class: 'wrap-anywhere' }, [util.el('span', { text: name, attrs: { dir: 'auto' } })]),
      util.el('p', { class: 'field-hint', text: meta })
    ]);
    if (report.details) {
      body.appendChild(util.el('p', { class: 'field-hint text-muted', text: '“' + util.isolate(report.details) + '”' }));
    }
    const button = util.el('button', {
      class: 'btn btn-sm btn-ghost',
      text: 'Retract',
      attrs: { type: 'button' },
      on: { click: function () { onRetractReport(report, name, button); } }
    });
    retractAbout.set(button, report.about);
    return util.el('li', { class: 'spread' }, [body, button]);
  }

  /**
   * Paint the reports list from resolved data. The empty state is a sentence,
   * never a blank hole.
   * @param {Object[]} reports ReportDocs, newest first
   * @param {Array<Object|null>} subjects public profile (or null) per report
   * @param {{about:string, ring:boolean}} [pressed] the report a Retract
   *   press was for, whether or not the retraction went through, and whether
   *   its button showed its focus ring when the press was confirmed (see
   *   onRetractReport)
   * @returns {void}
   */
  function renderReports(reports, subjects, pressed) {
    // Every repaint rebuilds the rows, so retracting a report removed the
    // Retract button a keyboard user was standing on, whether other reports
    // were left or not, and nothing put the focus anywhere else: Chromium
    // dropped it on <body>, and a screen reader was moved to the document.
    // The row it was in is noted first, and the focus goes to the Retract
    // button now in that row, the one before it when that was the last, or
    // to this panel's heading when none are left. Only when that focus shows
    // its ring (see showsRing), as it does after a retraction confirmed from
    // the keyboard: confirmed with the mouse, the focus went unseen to the
    // next report's Retract, and the Space a mouse user presses to scroll the
    // page opened that report's confirmation instead. Confirmed with no ring,
    // the focus goes to the heading, which no key presses, and not to <body>:
    // a screen reader's activation is such a confirmation, Chromium focusing
    // what it activates as a mouse press does, and on <body> the screen
    // reader was moved to the document again. On the heading the Space still
    // scrolls the page.
    //
    // The ring is the one the press showed, read when its confirmation was
    // answered. Read here, after the retraction's round trip, it was the ring
    // of whatever window was in front by then, and a window that is not in
    // front shows none: in Chromium's full build, with the retraction held
    // while another tab was in front, a retraction confirmed from the
    // keyboard was not handed on, and the focus was on <body> when the page
    // came back. In firebase mode the network holds the call.
    //
    // A Retract button whose report is still listed keeps the focus on that
    // report's new button: the focus moved to another report's Retract while
    // the retraction was out, or the button of a retraction that failed. Taken
    // by its row instead, the focus moved with Tab from Cy's retraction to
    // Bea's Retract, with Cy, Bea and Ada listed, ended on Ada's.
    const active = document.activeElement;
    const focusedRow = Array.prototype.indexOf.call(dom.reportsList.querySelectorAll('button'), active);
    const focusedAbout = focusedRow === -1 ? null : retractAbout.get(active);
    const keyed = focusedRow !== -1 && (pressed && pressed.about === focusedAbout ? pressed.ring : showsRing(active));
    dom.reportsList.textContent = '';
    if (!reports.length) {
      dom.reportsList.classList.add('hidden');
      setStatus(dom.reportsStatus, 'You have not reported anyone.');
      if (keyed) dom.reportsHeading.focus();
      else if (focusedRow !== -1) dom.reportsHeading.focus({ preventScroll: true });
      return;
    }
    setStatus(dom.reportsStatus, '');
    dom.reportsList.classList.remove('hidden');
    reports.forEach(function (report, index) {
      const subject = subjects[index];
      // A missing subject is expected. Deleted accounts keep their reports, and
      // the rules show a paused account only to the people it has a match or
      // a like with, which an account that ended the conversation no longer
      // has. The page gets no face either way and cannot tell which, so the
      // name says only what is true of both.
      //
      // A face it does get is one it can see, whatever its name. A name that
      // shows nothing (ZC.util.visibleText) is "Someone", as the matches page
      // names it (nameOf in js/matches.js), and not that sentence: Devin's
      // name written past the store as U+2069 and U+202E, which the store
      // reads as empty, had his row read "an account you can no longer see",
      // and the question "Retract your report about an account you can no
      // longer see?", at 390x844 and at 1280x800, while his conversation's
      // header named him "Someone". As two U+200F, or U+001C and U+0085, which
      // the store reads as two spaces, the row was blank and the question read
      // "Retract your report about ?".
      const shown = subject && typeof subject.displayName === 'string' ? subject.displayName.trim() : '';
      const name = !subject ? 'an account you can no longer see' : (util.visibleText(shown) ? shown : 'Someone');
      dom.reportsList.appendChild(reportRow(report, name));
    });
    if (focusedRow === -1) return;
    const buttons = Array.prototype.slice.call(dom.reportsList.querySelectorAll('button'));
    const same = buttons.filter(function (button) { return retractAbout.get(button) === focusedAbout; })[0];
    if (same) same.focus();
    else if (keyed) buttons[Math.min(focusedRow, buttons.length - 1)].focus();
    else dom.reportsHeading.focus({ preventScroll: true });
  }

  /**
   * Load the reports this account has filed and resolve each subject's public
   * name, then paint the panel. Called on boot and after every retraction.
   * @param {{about:string, ring:boolean}} [pressed] the retraction this
   *   follows (see renderReports)
   * @returns {Promise<void>}
   */
  async function loadReports(pressed) {
    setStatus(dom.reportsStatus, 'Loading your reports…');
    try {
      const reports = await ZC.store.getMyReports(me.uid);
      // One ask for every subject, not one each: a name that cannot be read is
      // shown as an account you can no longer see, as a missing one is, and
      // does not cost the panel its list.
      const faces = await ZC.store.getPublicProfiles(reports.map(function (report) { return report.about; }))
        .catch(function () { return {}; });
      const subjects = reports.map(function (report) { return faces[report.about] || null; });
      renderReports(reports, subjects, pressed);
    } catch (err) {
      console.error('[zc] Could not load your reports:', err);
      setStatus(dom.reportsStatus, 'Could not load your reports. Reload the page to try again.');
    }
  }

  /**
   * Confirm, retract one report, then repaint the panel.
   * @param {Object} report the ReportDoc being withdrawn
   * @param {string} name the subject's resolved display name
   * @param {HTMLElement} button the row's Retract control
   * @returns {Promise<void>}
   */
  async function onRetractReport(report, name, button) {
    // The name is set apart, as the row's detail is (see reportRow): with
    // nothing around it, "Retract your report about נועה ל.?" drew the name's
    // period first, at its right, at both sizes.
    const ok = typeof ui.confirm === 'function'
      ? await ui.confirm(
        'Retract your report about ' + util.isolate(name) + '? The project owner will no longer see it.',
        { title: 'Retract this report?', confirmLabel: 'Retract it', variant: 'danger' }
      )
      : true;
    if (!ok) return;
    // The ring, read while the page has the press, before any round trip
    // (see renderReports).
    const pressed = { about: report.about, ring: showsRing(button) };

    busy(button, true, 'Retracting…');
    try {
      const result = await ZC.store.retractReport(me.uid, report.about);
      toast(result.removed ? 'Report retracted.' : 'That report had already been removed.', 'success');
    } catch (err) {
      console.error('[zc] Could not retract the report:', err);
      toast('Could not retract that report. Please try again.', 'error');
    } finally {
      busy(button, false);
    }
    await loadReports(pressed);
  }

  /* ------------------------------------------------------------------------
     8. Export
     ------------------------------------------------------------------------ */

  /**
   * Hand a JSON string to the browser as a download.
   * @param {string} filename suggested file name
   * @param {string} text file contents
   * @returns {void}
   */
  function downloadJson(filename, text) {
    const blob = new Blob([text], { type: 'application/json' });
    const href = window.URL.createObjectURL(blob);
    const link = util.el('a', { class: 'hidden', attrs: { href: href, download: filename } });
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    // Give the download a moment to start before the blob goes away.
    window.setTimeout(function () { window.URL.revokeObjectURL(href); }, 4000);
  }

  /**
   * Build the export payload: everything of yours, as stored when it is made,
   * and only a name and an id for the people you matched with.
   *
   * Complete, or saying where it is not. Each conversation carries `complete`,
   * with a `note` when it is false, and the file carries `complete` for the
   * whole. It used to take the newest EXPORT_MESSAGE_LIMIT messages and write
   * them out with nothing beside them, so a file holding 500 messages read the
   * same whether the conversation had 500 or 501 — and a conversation that
   * could not be read went out as an empty list, which in a file means "no
   * messages". For the rest `complete` leans on the store: the three reads
   * behind it reject when they cannot read what is stored — an unreadable demo
   * entry, or a Firestore answer from the cache instead of the server — so an
   * export comes out whole, marked where it is not, or not at all.
   * @param {string} uid the account being exported
   * @returns {Promise<Object>} JSON-serialisable export
   */
  async function collectExport(uid) {
    // The account is read again with the rest, not taken from the copy this
    // page holds (`me`). That copy is the one the page loaded with, or the one
    // its own saves, or a theme, notifications or plan change or a demo reset
    // made in another tab of this browser, had it read again (onAccountDoc); a
    // profile saved since in another tab, or on another device, is not in it.
    // Measured in demo mode at 390x844 and at 1280x800, with Settings open and
    // the bio and pronouns saved from the profile editor in a second tab: the
    // file held the old bio and "she/they" under "complete": true, while the
    // store held the new ones. In firebase mode it costs one more read per
    // press, of users/{uid}.
    const [swipes, matches, account] = await Promise.all([
      ZC.store.getSwipes(uid),
      ZC.store.getMatches(uid),
      ZC.store.getUser(uid)
    ]);

    const conversations = [];
    for (let i = 0; i < matches.length; i += 1) {
      const view = matches[i];
      let messages = [];
      let note = '';
      try {
        // One more than the limit, so a conversation that goes past it can be
        // told from one that stops exactly on it. It costs a read only when there
        // is a message there to read.
        const newest = await ZC.store.getMessages(view.matchId, { limit: EXPORT_MESSAGE_LIMIT + 1 });
        messages = newest.slice(Math.max(0, newest.length - EXPORT_MESSAGE_LIMIT));
        if (newest.length > EXPORT_MESSAGE_LIMIT) {
          note = 'Longer than ' + EXPORT_MESSAGE_LIMIT + ' messages: only the newest ' +
            EXPORT_MESSAGE_LIMIT + ' are included.';
        }
      } catch (err) {
        console.warn('[zc] Could not read one conversation for the export.', err);
        note = 'This conversation could not be read when the export was made, so its messages are missing.';
      }
      const entry = {
        matchId: view.matchId,
        with: { uid: view.otherUid, displayName: (view.other && view.other.displayName) || '' },
        matchedAt: view.createdAt || null,
        complete: !note
      };
      if (note) entry.note = note;
      entry.messages = messages;
      conversations.push(entry);
    }

    return {
      app: 'zero-cost-ai-dating',
      version: (ZC.config && ZC.config.version) || '1.0.0',
      storage: ZC.store.mode,
      exportedAt: new Date().toISOString(),
      complete: conversations.every(function (entry) { return entry.complete; }),
      // With no document read back, the page's copy is the account there is.
      account: account || me,
      swipes: swipes,
      conversations: conversations
    };
  }

  /**
   * Build and download the export file.
   * @returns {Promise<void>}
   */
  async function onExport() {
    busy(dom.exportData, true, 'Gathering…');
    try {
      const payload = await collectExport(me.uid);
      downloadJson('zero-cost-ai-dating-' + util.todayKey() + '.json', JSON.stringify(payload, null, 2));
      const short = payload.conversations.filter(function (entry) { return !entry.complete; }).length;
      if (short) {
        toast('Export downloaded, but it is not complete: ' + short +
          (short === 1 ? ' conversation is' : ' conversations are') +
          ' missing messages. The file marks which, and why.', 'warn', 8000);
      } else {
        toast('Export downloaded.', 'success');
      }
    } catch (err) {
      console.error('[zc] Export failed:', err);
      toast('Could not build the export. Please try again.', 'error');
    } finally {
      busy(dom.exportData, false);
    }
  }

  /* ------------------------------------------------------------------------
     9. Demo reset
     ------------------------------------------------------------------------ */

  /**
   * Wipe and re-seed the demo database, then reload this page. The browser's
   * other tabs are told to re-read the account, whose document the reset
   * rebuilt from the seed; their live lists already follow the store.
   * @returns {Promise<void>}
   */
  async function onResetDemo() {
    const ok = typeof ui.confirm === 'function'
      ? await ui.confirm(
        'This wipes the demo database in this browser and seeds the bundled sample profiles again.\nYour swipes, matches, messages and reports are deleted. Accounts you created here stay signed up and keep their profiles; the demo account’s profile is rebuilt from the seed.',
        { title: 'Reset the demo data?', confirmLabel: 'Reset it', variant: 'danger' }
      )
      : true;
    if (!ok) return;

    busy(dom.resetDemo, true, 'Resetting…');
    try {
      await ZC.store.resetDemo();
      // This page reloads; the other open tabs held their copy of the
      // account, so a plans page went on showing a Premium plan the reset had
      // put back to the seed's Free, and its nav the likes badge with it. The
      // re-read costs nothing here: demo mode reads this browser's storage.
      if (ZC.app && typeof ZC.app.accountChanged === 'function') ZC.app.accountChanged();
      toast('Demo data reset. Reloading…', 'success');
      leaving = true;
      window.setTimeout(function () { window.location.reload(); }, 700);
    } catch (err) {
      console.error('[zc] Could not reset the demo data:', err);
      busy(dom.resetDemo, false);
      toast('Could not reset the demo data.', 'error');
    }
  }

  /* ------------------------------------------------------------------------
     10. Account deletion

     ZC.store has no "delete this user" method — nothing else in the app needs
     one — so the last step reaches past the facade on purpose: localStorage in
     demo mode, the users collection in Firebase mode. Everything before it
     (swipes, matches, conversations) goes through the store as normal.
     ------------------------------------------------------------------------ */

  /**
   * Read a JSON map out of localStorage, tolerating corrupt entries.
   * @param {string} key storage key
   * @returns {Object} the map, or an empty object
   */
  function readMap(key) {
    let raw = null;
    try {
      raw = window.localStorage.getItem(key);
    } catch (err) {
      return {};
    }
    if (!raw) return {};
    try {
      const parsed = JSON.parse(raw);
      return (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) ? parsed : {};
    } catch (err) {
      return {};
    }
  }

  /**
   * Store a JSON map, reporting failure to the caller.
   * @param {string} key storage key
   * @param {Object} value the map
   * @returns {boolean} true when it landed
   */
  function writeMap(key, value) {
    try {
      window.localStorage.setItem(key, JSON.stringify(value));
      return true;
    } catch (err) {
      console.warn('[zc] Could not write ' + key + ' while deleting the account.', err);
      return false;
    }
  }

  /**
   * Drop a demo account's saved credentials. The account's data itself is
   * removed by ZC.store.deleteAccountData; the credential vault is auth's
   * private key-by-email map, so it is cleared separately here.
   * @param {string} email the address the credentials are keyed by
   * @returns {void}
   */
  function removeDemoCredentials(email) {
    const address = String(email || '').trim().toLowerCase();
    if (!address) return;
    const credentials = readMap(CREDENTIALS_KEY);
    if (credentials[address]) {
      delete credentials[address];
      writeMap(CREDENTIALS_KEY, credentials);
    }
  }

  /**
   * Note in this browser that the deletion of an account has begun, or take
   * the note away once it has finished (see DELETING_KEY).
   * @param {string} uid the account
   * @param {boolean} begun true as the purge begins, false once the sign-in
   *   has gone too
   * @returns {void}
   */
  function noteDeletion(uid, begun) {
    const deleting = readMap(DELETING_KEY);
    if (begun) {
      deleting[uid] = true;
    } else {
      if (!deleting[uid]) return;
      delete deleting[uid];
    }
    writeMap(DELETING_KEY, deleting);
  }

  /**
   * Say, as the page loads, that a deletion of this account begun in this
   * browser did not finish, and how to finish it. A page left part-way
   * through a deletion is cut off with the account part-deleted and its
   * sign-in working (see holdThePage), and the page it came back to said
   * nothing of it. Measured against the emulators at 390x844, four runs, a
   * reload 150 ms after Continue answered Leave: Settings came back 192 and
   * 211 ms after Continue at the emulators' own speed, and 1,485 and
   * 1,496 ms after it with each Auth request 400 ms slower, each Firestore
   * post 150 ms slower and the load of Settings 1,300 ms slower, each time
   * with the account's report deleted, its six other documents and its
   * sign-in kept, the password still signing in, and nothing on the page or
   * in a toast. Measured the same way since, it came back 197 and 212 ms
   * after Continue, and 1,492 and 1,498 ms, saying this; Back 150 ms after
   * Continue, on a Settings opened from Matches, was on Matches at 219 ms,
   * and Settings opened from there said it. At 1280x800 it came back 206 and
   * 217 ms after Continue, and 1,519 and 1,530 ms, saying this, once with
   * nothing yet deleted: the purge had begun, so some of the data "may" be
   * gone. It is said on every load for the account until the deletion has
   * finished, and nothing more is deleted until the person asks again. The
   * box is left unmarked: nothing in it is wrong.
   * @returns {void}
   */
  function sayUnfinishedDeletion() {
    if (!readMap(DELETING_KEY)[me.uid]) return;
    setFieldError(null, dom.deleteError,
      'Your account’s deletion did not finish, and it is not all-or-nothing — some of your data may already be gone. ' +
      'Your sign-in still works, so type DELETE and press “Delete my account” to remove the rest.');
    toast('Your account’s deletion did not finish. Run it again to remove the rest.', 'warn', 8000);
  }

  // What the page says when the person was not confirmed before a deletion,
  // by the reason reauthenticateForDeletion gives. Nothing has been deleted
  // then, and each one says so; on an account whose deletion this browser
  // began and did not see finish, each says that nothing more was (see
  // onDeleteAccount). An account Firebase says has gone, or been disabled, is
  // told so on the sign-in page it is taken to instead (see
  // ACCOUNT_GONE_ANSWERS); a disabled one Firebase could not answer for is
  // told here. A reason with no sentence of its own is given the last one,
  // and so is another account's, when Firebase could not be asked whether
  // the account had gone instead (see onDeleteAccount).
  const NOT_CONFIRMED = {
    cancelled: 'Nothing was deleted.',
    empty: 'No password was entered, so nothing was deleted. Enter it and try again.',
    'auth/wrong-password': 'That password is not right, so nothing was deleted. Try again.',
    'auth/invalid-credential': 'That password is not right, so nothing was deleted. Try again.',
    'auth/too-many-requests': 'Too many attempts from this device, so nothing was deleted. Wait a minute, then try again.',
    'auth/network-request-failed': 'The network did not answer, so nothing was deleted. Check your connection and try again.',
    'auth/popup-blocked': 'Your browser blocked the Google window, so nothing was deleted. Allow pop-ups for this site and try again.',
    'auth/user-mismatch': 'That is not the account signed in here, so nothing was deleted.',
    'auth/user-disabled': 'This account has been disabled, so nothing was deleted.',
    unknown: 'It could not be confirmed that this is you, so nothing was deleted. Try again.'
  };

  // The refusals that can mean the account itself has gone, which Firebase
  // is asked about before the page says anything (see onDeleteAccount).
  // Measured against the emulators, with the account's sign-in deleted while
  // this prompt was open, as another device deletes it. With email
  // enumeration protection off, as the Auth emulator runs and as projects
  // made before 15 September 2023 run unless it was turned on: the right
  // password was refused auth/user-mismatch, since Firebase answers a
  // password checked for a deleted account EMAIL_NOT_FOUND, which the SDK
  // reports as auth/user-not-found and its reauthentication turns into the
  // answer to another account's password, and the page said "That is not the
  // account signed in here, so nothing was deleted." and stayed on Settings,
  // signed in. With protection on, as projects made since then run and as
  // docs/DEPLOY.md recommends, Firebase answers that password
  // INVALID_LOGIN_CREDENTIALS, as it answers a wrong one, which SDK 10.12.2
  // reports as auth/invalid-credential, and the page said "That password is
  // not right, so nothing was deleted. Try again." and stayed on Settings,
  // signed in, saying it again at every press of Delete with the right
  // password. Asked about, a wrong password costs one round trip more
  // (accounts:lookup) before it is said. The other three are the answers
  // auth.js reads as an account that has gone. Gone, or disabled, the
  // account is taken to the sign-in page, which says which (leaveIfGone in
  // auth.js).
  const ACCOUNT_GONE_ANSWERS = ['auth/user-mismatch', 'auth/invalid-credential', 'auth/user-not-found', 'auth/user-disabled', 'auth/user-token-expired'];

  /**
   * Ask who is there, and reauthenticate the Firebase session with the
   * answer, so that it is fresh enough to delete itself: the password, in a
   * dialog, for a password account, and the provider's popup otherwise. The
   * popup is asked for before anything here is awaited, so a call made from a
   * click asks for it while the click's activation lasts (see onDeleteAccount).
   * The page is held from the answer, and for a provider's popup from the
   * call that asks for it (see holdThePage): it is still held when this
   * returns '', for the deletion that follows, and let go when Firebase
   * refuses the answer or the popup is closed unanswered.
   * @param {Object} account firebase.auth().currentUser
   * @returns {Promise<string>} '' when it went through; otherwise 'cancelled'
   *   when the person did not answer, 'empty' when they answered Continue
   *   with the box empty, or the code Firebase refused it with
   */
  async function reauthenticateForDeletion(account) {
    const providers = Array.isArray(account.providerData) ? account.providerData : [];
    const usesPassword = providers.some(function (p) { return p && p.providerId === 'password'; });

    if (!usesPassword) {
      // Google (or any popup provider): re-run the provider flow. The page is
      // held from this call (see holdThePage): the popup's answer is checked
      // by round trips that begin out of the page's sight, so the call is the
      // last moment it can be held from. Holding it awaits nothing, so the
      // popup is still asked for inside the click. A popup closed unanswered
      // keeps the page held until the SDK reports it closed, which the SDK
      // the pages load (10.12.2) does 8 to 10 s after the window closes, as
      // read in its source: it looks at the window every 2 s, then waits 8 s
      // for an answer still on its way. Not measured: against the emulator
      // too, the SDK loads Google's api.js from apis.google.com, for the
      // channel the answer comes back on, before it opens the popup, and no
      // spec stands in for that. Its links and Sign out answer nothing
      // meanwhile, and the button reads "Confirming…".
      holdThePage(true);
      try {
        await account.reauthenticateWithPopup(new firebase.auth.GoogleAuthProvider());
        return '';
      } catch (err) {
        holdThePage(false);
        console.warn('[zc] Reauthentication popup failed.', err);
        return refusal(err);
      }
    }

    // Email/password: collect the password in a modal and reauthenticate.
    let password = '';
    const input = ZC.util.el('input', {
      class: 'input',
      attrs: { type: 'password', autocomplete: 'current-password', 'aria-label': 'Current password' },
      on: {
        input: function (event) { password = event.target.value; },
        // Enter in the box answers as Continue does. It did nothing: with
        // the right password typed, Enter left the prompt open and sent no
        // request in 1,200 ms. Only a fresh press of it, though. The prompt
        // opens in the keydown of an Enter that presses "Delete my account",
        // with the focus put in this box, so the repeats of that Enter held
        // down land here, measured all ten of ten, and each would answer the
        // box empty. This listener hears them before the dialog's own does,
        // so it is the one that has to let them go.
        keydown: function (event) {
          if (event.key !== 'Enter' || event.repeat) return;
          const dialog = input.closest('.modal');
          const go = dialog && dialog.querySelector('.modal-foot .btn-danger');
          if (!go) return;
          event.preventDefault();
          go.click();
        }
      }
    });
    const body = ZC.util.el('div', { class: 'stack stack-sm' }, [
      ZC.util.el('p', { text: 'Deleting your account needs your password. Enter it to continue.' }),
      input
    ]);
    const choice = await ZC.ui.modal({
      title: 'Confirm it’s you',
      body: body,
      actions: [
        { id: 'cancel', label: 'Cancel', variant: 'ghost' },
        { id: 'confirm', label: 'Continue', variant: 'danger' }
      ]
    });
    swallowRestOfRun();
    if (choice !== 'confirm') return 'cancelled';
    if (!password) return 'empty';
    // Held from the answer, not from Firebase's (see holdThePage), and let go
    // again if Firebase refuses it.
    holdThePage(true);
    try {
      const credential = firebase.auth.EmailAuthProvider.credential(account.email, password);
      await account.reauthenticateWithCredential(credential);
      return '';
    } catch (err) {
      holdThePage(false);
      console.warn('[zc] Reauthentication failed.', err);
      return refusal(err);
    }
  }

  /**
   * Let the presses left of the run that answered the password prompt land on
   * nothing, now that it has closed, until a press begins a click of its own.
   * On a phone the prompt is a sheet along the bottom of the window with its
   * buttons over the tab bar, so the second press of a double-click on one of
   * them came down on a tab once the first had closed it, and the page left.
   * Measured against the emulators at 390x844: with the right password, the
   * second press of a double-click on Continue, counted 2, landed on the
   * Settings tab under it, and the page went to /settings in the middle of
   * the deletion, 141 to 160 ms after the first press with the presses 100 ms
   * apart, none of the account deleted or only its report, and 312 ms after it
   * with them 250 ms apart, its report, its swipe and the like aimed at it
   * deleted; the rest of it and its sign-in were kept, and nothing was said.
   * Two taps 100 ms apart did the same. The same double-click on Cancel went
   * to the Matches tab, and on Continue with a wrong password it loaded
   * Settings again, each time without the sentence that said nothing was
   * deleted. The dialog lets go of the rest of a run that began before it
   * opened (leftOverPresses in utils.js); this lets go of the rest of the one
   * that closed it, by the same rule: a press counted on from the press before
   * it, or one within half a second of that press being let up that lands
   * within 48px of it or follows a press let go here. A press let go moves no
   * focus and its click reaches nothing. Closed from the keyboard, the press
   * before is the last one made in or before the prompt, and the next press is
   * a click of its own unless it comes within half a second of that one and
   * within 48px of it.
   * @returns {void}
   */
  function swallowRestOfRun() {
    if (typeof ui.leftOverPresses !== 'function') return;
    const leftOver = ui.leftOverPresses();
    const press = function (event) {
      if (leftOver.press(event)) {
        event.preventDefault();
        return;
      }
      document.removeEventListener('mousedown', press, true);
      document.removeEventListener('click', click, true);
    };
    const click = function (event) {
      if (!leftOver.click(event)) return;
      event.preventDefault();
      event.stopPropagation();
    };
    document.addEventListener('mousedown', press, true);
    document.addEventListener('click', click, true);
  }

  /**
   * Keep a press on one of the page's own links, or on Sign out, from leaving
   * it while a deletion runs (see holdThePage).
   * @param {MouseEvent} event a click anywhere on the page
   * @returns {void}
   */
  function holdLinks(event) {
    const target = event.target;
    if (!target || typeof target.closest !== 'function' || !target.closest('a[href], [data-signout]')) return;
    event.preventDefault();
    event.stopPropagation();
  }

  /**
   * Ask before the page is left while a deletion runs (see holdThePage).
   * Browsers show their own wording; all this can do is ask for the prompt.
   * @param {BeforeUnloadEvent} event the page is about to be left
   * @returns {void}
   */
  function askBeforeLeaving(event) {
    event.preventDefault();
    event.returnValue = '';
  }

  /**
   * Whether the account card or the discovery card holds a change its Save
   * button has not stored: a name that differs from nameBaseline, or a
   * discovery control that differs from discoveryBaseline. A control moved
   * and moved back holds none. The theme and the notifications switch save
   * themselves as they are clicked, and a deletion asks a question of its
   * own (see holdThePage).
   * @returns {boolean}
   */
  function unsavedHere() {
    if (dom.nameInput.value.trim() !== nameBaseline) return true;
    const now = discoveryFields(discoveryValues());
    return Object.keys(now).some(function (field) { return now[field] !== discoveryBaseline[field]; });
  }

  /**
   * Ask before the page is left with a change its Save button has not stored
   * (unsavedHere), as the profile editor asks before its own edits are left
   * behind. Browsers show their own wording; all this can do is ask for the
   * prompt. "Show me in other people's decks" is saved by Save preferences,
   * while the notifications switch under it, which looks the same, saves
   * itself as it is clicked. Measured in demo mode at 390x844 and at
   * 1280x800 before this asked: with the pause clicked off, leaving by the
   * nav's Discover or Profile link, by Back or by a reload asked nothing,
   * nothing on the page had said the pause was not saved, and the account
   * stayed in every deck, its switch on again when Settings was opened
   * again. A distance moved and left was dropped the same way. The profile
   * editor, left by the same Discover link with its bio edited, asked once.
   *
   * Nothing is asked once the page has begun to leave by itself (`leaving`):
   * after the app's `zc:leaving`, as the profile editor lets its edits go
   * with a session that has ended; on this page's own reloads, where "Stay"
   * would leave their button on "Reloading…"; and on its way to the landing
   * page once the account has been deleted.
   * @param {BeforeUnloadEvent} event the page is about to be left
   * @returns {void}
   */
  function askIfUnsaved(event) {
    if (leaving || !unsavedHere()) return;
    event.preventDefault();
    event.returnValue = '';
  }

  /**
   * Hold the page while a deletion runs, from the moment the person answers
   * who they are (for a provider's popup, from the moment it is asked for)
   * until it has finished or stopped: its links and Sign out
   * answer nothing, and leaving it any other way (a reload, Back, closing the
   * tab) asks first. The answer is checked by round trips, the purge is a
   * walk of them, and the sign-in goes after it; a page being left runs on
   * until the next one comes up, so one left before the end is cut off
   * part-way, the account part-deleted and its sign-in still working, with
   * nothing said. Measured against the emulators at 390x844 before the page
   * was held:
   * with the right password given, a tap on the Matches tab 150 ms after
   * Continue left for it with the account's swipe and report deleted, and one
   * 300 ms after left with only its sign-in and its two documents kept.
   *
   * It was held at first only once Firebase had confirmed the password, which
   * takes two round trips (accounts:signInWithPassword, then accounts:lookup),
   * and a page left while they ran was not asked about. Measured the same way
   * with each Auth request 400 ms slower, each Firestore post 150 ms slower
   * and the load of Matches or Settings 1,300 ms slower, as on a slow phone
   * connection: a tap on the Matches tab 183 ms after Continue began the load
   * of Matches at 185 ms, while the password was still being checked; the
   * purge began at 1,047 ms, and Matches came up at 1,504 ms with the
   * account's report deleted and its sign-in and the rest kept, nothing said
   * and nothing asked. A tap 423 ms after left the same way with its swipe
   * deleted too, and a reload 168 ms after asked nothing and reloaded with the
   * report deleted. So it is held from the answer: from Continue with a
   * password in the box, and from the call that asks for a provider's popup,
   * whose answer comes back by round trips the page does not see begin. Held
   * so, taps 184, 438 and 637 ms after Continue were held and the deletion
   * finished whole, at the home page 2,914, 2,832 and 2,810 ms after it, and
   * the reload asked first, 169 ms after it. Answered Leave, the page still
   * runs until the next one comes up, so the purge began meanwhile and had
   * deleted the report when Settings came up again at 1,485 ms, its sign-in
   * and the rest kept and nothing said, as a page left part-way through the
   * purge is cut off.
   *
   * A deletion run again finishes it, but only a person who knows it stopped
   * runs it again, so the next load of this page for the account in this
   * browser says it did not finish (see sayUnfinishedDeletion). The question
   * goes when the deletion does, when Firebase refuses the answer, and when
   * the app leaves by itself (`zc:leaving`, see wire), as matches.js's does
   * for a message still sending.
   * @param {boolean} on true while a deletion runs
   * @returns {void}
   */
  function holdThePage(on) {
    if (on) {
      document.addEventListener('click', holdLinks, true);
      window.addEventListener('beforeunload', askBeforeLeaving);
      return;
    }
    document.removeEventListener('click', holdLinks, true);
    window.removeEventListener('beforeunload', askBeforeLeaving);
  }

  /**
   * Why a reauthentication did not go through, as reauthenticateForDeletion
   * reports it: a popup closed before it answered is a cancel, like the
   * dialog's Cancel.
   * @param {*} err what Firebase rejected with
   * @returns {string} 'cancelled', the error's code, or 'unknown'
   */
  function refusal(err) {
    const code = err && typeof err.code === 'string' ? err.code : '';
    if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') return 'cancelled';
    return code || 'unknown';
  }

  /**
   * Delete the Firebase sign-in itself. The person was asked who they are
   * just before the purge (see onDeleteAccount), so this normally goes
   * through at once; a purge that outlasted Firebase's recent-login window is
   * answered auth/requires-recent-login, and they are asked again here,
   * outside the click, where a browser may block a provider's popup.
   * Throws when the login could not be removed, so the caller never reports a
   * deletion that did not fully happen.
   * @returns {Promise<void>}
   */
  async function deleteFirebaseSignIn() {
    const handles = ZC.firebase;
    const account = handles && handles.auth && handles.auth.currentUser;
    if (!account || typeof account.delete !== 'function') return;
    try {
      await account.delete();
    } catch (err) {
      if (!err || err.code !== 'auth/requires-recent-login') throw err;
      if (await reauthenticateForDeletion(account)) {
        const abort = new Error('Reauthentication was cancelled or failed.');
        abort.code = 'auth/requires-recent-login';
        throw abort;
      }
      await account.delete();
    }
  }

  /**
   * Delete the account and everything attached to it, then sign out.
   * @returns {Promise<void>}
   */
  async function onDeleteAccount() {
    if (dom.deleteInput.value.trim().toUpperCase() !== DELETE_PHRASE) {
      setFieldError(dom.deleteField, dom.deleteError,
        'Type ' + DELETE_PHRASE + ' exactly to confirm.', dom.deleteInput);
      dom.deleteInput.focus();
      return;
    }

    const uid = me.uid;
    const email = me.email;
    // 1. Who is asking, before anything is deleted (firebase mode). Firebase
    //    deletes a sign-in only when the session signed in recently, and does
    //    not say how recently; this used to find that out by trying: the purge
    //    ran, account.delete() answered auth/requires-recent-login, and only
    //    then was the password asked for. While that prompt was open, for as
    //    long as the person took, the data was gone and the sign-in still
    //    worked. Measured against the emulators, with account.delete() made to
    //    answer that once, as Firebase does for an older sign-in: the prompt
    //    opened 274 ms after the click with every document of the account
    //    already deleted; meanwhile a Settings save on a second device signed
    //    in to it built users/{uid} and discovery/{uid} again, and a Like on a
    //    deck on a third was stored from it; then Cancel, and a wrong password
    //    the same, left "Your data was deleted, but the sign-in itself was
    //    not." A Google account's popup was asked for after the purge's round
    //    trips as well: 352 ms after the click at the emulator's own speed,
    //    4,581 ms with 500 ms added to every request, and 10,423 ms with
    //    800 ms, by when the click's activation had run out
    //    (navigator.userActivation.isActive was false), so a popup blocker
    //    could refuse it.
    //
    //    So it asks every time, not only when the session signed in longer
    //    ago than some margin. Firebase does not publish its window and the
    //    emulator enforces none, so a margin would be a guess no suite could
    //    check; asking for the password again before something that cannot
    //    be undone is what people expect; and asking first closes the gap
    //    whatever the window is. The popup is asked for in the click itself,
    //    before anything is awaited, so it keeps the click's activation.
    //    Once the person is confirmed the session has just signed in, so the
    //    purge and the sign-in's deletion run inside the window; a purge that
    //    outlasts it is asked again (deleteFirebaseSignIn). Cancel, or a
    //    password Firebase refuses, deletes nothing, says so, and gives the
    //    button back to try again. Measured the same way since: the prompt
    //    opened 8 ms after the click with every document in place, and the
    //    popup was asked for within 1 ms of it, the activation still on, with
    //    nothing and with 300, 500, 800 or 1,200 ms added to every request.
    const handles = ZC.store.mode === 'firebase' ? ZC.firebase : null;
    const account = handles && handles.auth && handles.auth.currentUser;
    busy(dom.deleteButton, true, account ? 'Confirming…' : 'Deleting…');
    if (account) {
      clearFieldError(dom.deleteField, dom.deleteError, dom.deleteInput);
      const refused = await reauthenticateForDeletion(account);
      // Asked of Firebase itself, as a save on a deleted account asks it:
      // when the account has gone, its session is ended, and the page is
      // taken to the sign-in page, which says what happened to it there
      // (leaveIfGone in auth.js): "This account no longer exists." Another
      // Google account chosen in the popup is refused auth/user-mismatch too,
      // and is still there to be told so here. A disabled account is ended
      // the same way, but it has not gone, and it is told it was disabled:
      // "This account has been disabled, so nothing was deleted." Measured
      // with the account disabled through the emulator while the prompt was
      // open, before it was told apart: the right password was answered "This
      // account no longer exists.", and the page went to the sign-in page with
      // the account's sign-in and its seven documents still stored. Both used
      // to be said here, on a page already on its way to the sign-in page, and
      // were on screen for 13 to 19 ms (see leaveIfGone). The button is given
      // back only once Firebase has answered, on a page that is staying.
      //
      // A disabled account whose deletion this browser began and has not seen
      // finish (see sayUnfinishedDeletion) is not told that nothing was
      // deleted, though: that deletion may already have removed some of its
      // data. Its word has the sign-in page say that nothing more was deleted,
      // and that the deletion that did not finish may already have removed
      // some of the data, as the refusals below say on such an account.
      // Measured against the emulators on 68e3c1e, with a deletion cut off by
      // a reload once its first batch, the account's report, had landed, and
      // the account disabled while the prompt that asked again was open: the
      // sign-in page said "This account has been disabled, so nothing was
      // deleted.", with the report gone. Only this account's place in the note
      // counts, and the note is this browser's: a deletion begun on another
      // device and cut off there is still told here that nothing was deleted.
      let ended = 'deletion-gone';
      if (refused === 'auth/user-disabled') {
        ended = readMap(DELETING_KEY)[uid] ? 'deletion-disabled-unfinished' : 'deletion-disabled';
      }
      const asked = ACCOUNT_GONE_ANSWERS.indexOf(refused) !== -1 && ZC.auth && typeof ZC.auth.leaveIfGone === 'function'
        ? await ZC.auth.leaveIfGone(uid, ended)
        : '';
      if (asked === 'gone') return;
      // Nor is a refusal said on a page the app has begun to leave
      // (`zc:leaving`, see wire): for the sign-in page, when another tab
      // signed out while Firebase was asked, or for the landing page, once
      // this page's own Sign out, pressed meanwhile, has gone through. An
      // answer that comes while that Sign out is still out, 3 to 14 ms
      // measured, is still said. Measured against the emulators at
      // 390x844, with a Google account's popup refused auth/user-mismatch and
      // accounts:lookup held at the network until let through: with a
      // sign-out made in another tab, "That is not the account signed in
      // here, so nothing was deleted." was written 2 ms after the page began
      // to leave for the sign-in page, and drawn for one frame or none; with
      // Sign out pressed and the landing page's load 1,500 ms slower, it was
      // written 400 ms after the page began to leave for the landing page,
      // and stayed on screen 1,111 ms, 66 frames, until that page came up.
      if (refused && leaving) return;
      busy(dom.deleteButton, false);
      if (refused) {
        // auth/user-mismatch answers another Google account chosen in the
        // popup, and auth/invalid-credential a wrong password; each also
        // answers a password checked for an account deleted elsewhere, the
        // first with email enumeration protection off and the second with it
        // on (see ACCOUNT_GONE_ANSWERS). Only the question above tells them
        // apart, and when it did not reach Firebase ('unknown') neither is
        // known. Measured against the emulators at 390x844, with the
        // account's sign-in deleted through the emulator while the prompt
        // was open and accounts:lookup failing as a dropped connection
        // fails, before each was told apart here: the right password was
        // answered "That is not the account signed in here, so nothing was
        // deleted." with protection off, and "That password is not right, so
        // nothing was deleted. Try again." with it on, false both times for
        // the account the person had signed in as.
        const said = (refused === 'auth/user-mismatch' || refused === 'auth/invalid-credential') && asked === 'unknown'
          ? NOT_CONFIRMED.unknown
          : (NOT_CONFIRMED[refused] || NOT_CONFIRMED.unknown);
        // On an account whose deletion this browser began and has not seen
        // finish (see sayUnfinishedDeletion), that deletion may already have
        // removed some of its data, so none of these may say nothing was
        // deleted. Each says "Nothing was deleted." or "so nothing was
        // deleted"; there it says nothing more was, and adds that the deletion
        // that did not finish may already have removed some of the data, as
        // the notice it replaces had said. Measured against the emulators at
        // 390x844 and 1280x800 before it did, with the purge cut off by a
        // reload once its first batch, the account's report, had landed:
        // Cancel said "Nothing was deleted." under the box and in a toast, in
        // place of the notice, and Continue with the box empty said "No
        // password was entered, so nothing was deleted. Enter it and try
        // again."
        const told = readMap(DELETING_KEY)[me.uid]
          ? said.replace('Nothing was deleted.', 'Nothing more was deleted.')
            .replace('so nothing was deleted', 'so nothing more was deleted') +
            ' The deletion that did not finish may already have removed some of your data.'
          : said;
        // Said in the box's error line, with the box itself left unmarked:
        // it holds the phrase it asks for, and what was not given is the
        // password. Marked, it read aria-invalid="true" and was drawn in the
        // error colour after a Cancel or a wrong password.
        setFieldError(null, dom.deleteError, told);
        toast(told, refused === 'cancelled' ? 'info' : 'warn');
        return;
      }
      busy(dom.deleteButton, true, 'Deleting…');
      // Held since the person answered (see reauthenticateForDeletion), and
      // not let go from here until the deletion has finished or stopped.
      holdThePage(true);
    }
    let dataGone = false;
    try {
      // 2. Every stored trace of the account: its own swipes, the likes aimed
      //    at it, matches with their messages, the discovery projection and the
      //    account document. A pass aimed at it is the passer's decision, which
      //    this account may not read, and it stays with them. Noted in this
      //    browser first, and the note taken away only once the sign-in has
      //    gone too, so that this page, loaded for the account in between,
      //    says the deletion did not finish (see DELETING_KEY).
      noteDeletion(uid, true);
      await ZC.store.deleteAccountData(uid);
      dataGone = true;

      // 3. The sign-in itself. In firebase mode this asks again when the
      //    purge outlasted Firebase's window, and throws if the login could
      //    not be removed — the flow never claims success while the identity
      //    is still usable. Deleting it ends the Firebase session, which a
      //    guarded page reads as a sign-out in another tab unless told this
      //    one is on purpose.
      if (ZC.auth && typeof ZC.auth.endingSession === 'function') ZC.auth.endingSession();
      if (ZC.store.mode === 'firebase') await deleteFirebaseSignIn();
      else removeDemoCredentials(email);
      noteDeletion(uid, false);

      // 4. End the session and leave.
      if (ZC.auth && typeof ZC.auth.signOut === 'function') {
        try {
          await ZC.auth.signOut();
        } catch (err) {
          console.warn('[zc] Account deleted but sign-out complained.', err);
        }
      }
      toast('Your account and its data have been deleted.', 'success');
      const home = (ZC.app && typeof ZC.app.url === 'function') ? ZC.app.url('swipe.html') : 'swipe.html';
      holdThePage(false);
      leaving = true;
      window.location.replace(home);
    } catch (err) {
      console.error('[zc] Account deletion failed:', err);
      // The page stays, so a session change made elsewhere must move it again.
      if (ZC.auth && typeof ZC.auth.endingSession === 'function') ZC.auth.endingSession(false);
      holdThePage(false);
      busy(dom.deleteButton, false);
      if (dataGone) {
        // The data was removed but the sign-in survives; be precise about it.
        setFieldError(dom.deleteField, dom.deleteError,
          'Your data was deleted, but the sign-in itself was not. Press “Delete my account” again to finish.',
          dom.deleteInput);
        toast('Data deleted, but the sign-in remains. Press Delete my account again to finish.', 'warn', 8000);
      } else {
        // Deliberately not "nothing was changed". The purge is a traversal of
        // several collections with no transaction around it — there cannot be
        // one, on the free tier, from a browser — so a failure part-way leaves
        // the account part-way removed. Saying otherwise would be comforting
        // and wrong. Retrying is safe and is the way to finish: a second run
        // looks up what is left and deletes it, so it picks up exactly where
        // the first stopped. Deleting what had already gone would not do:
        // measured against the emulators, the rules refused that for a
        // report, a match and a like aimed at the account. Only the account's
        // two documents are deleted by name, and deleting those once gone
        // goes through.
        setFieldError(dom.deleteField, dom.deleteError,
          'Deletion did not finish, and it is not all-or-nothing — some of your data may already be gone. ' +
          'Your sign-in is untouched, so press “Delete my account” again to remove the rest.', dom.deleteInput);
        toast('Deletion did not finish. Run it again to remove the rest.', 'error', 8000);
      }
    }
  }

  /* ------------------------------------------------------------------------
     11. Wiring
     ------------------------------------------------------------------------ */

  /**
   * Attach every handler on the page. Called once, after the user document is
   * loaded, so no control can be used before it has a value.
   * @returns {void}
   */
  function wire() {
    dom.accountForm.addEventListener('submit', onSaveAccount);
    dom.nameInput.addEventListener('input', function () {
      clearFieldError(dom.nameField, dom.nameError, dom.nameInput);
      setStatus(dom.accountStatus, '');
    });

    dom.discoveryForm.addEventListener('submit', onSaveDiscovery);
    genderBoxes().forEach(function (box) {
      box.addEventListener('change', function () {
        clearFieldError(dom.interestedField, dom.interestedError, genderBoxes());
        setStatus(dom.discoveryStatus, '');
      });
    });
    dom.ageMin.addEventListener('input', function () {
      clampAgeHandles('min');
      renderAgeValue();
    });
    dom.ageMax.addEventListener('input', function () {
      clampAgeHandles('max');
      renderAgeValue();
    });
    dom.distance.addEventListener('input', renderDistanceValue);

    themeRadios().forEach(function (radio) {
      radio.addEventListener('change', function () {
        if (radio.checked) onThemeChange(radio.value);
      });
    });
    dom.notifications.addEventListener('change', function () {
      onNotificationsChange(dom.notifications.checked);
    });

    dom.firebaseForm.addEventListener('submit', onSaveFirebase);
    dom.resetFirebase.addEventListener('click', onResetFirebase);
    dom.firebaseInput.addEventListener('input', function () {
      clearFieldError(dom.firebaseField, dom.firebaseError, dom.firebaseInput);
    });

    // The reports list is a plain semantic <ul> with no dedicated CSS class,
    // so the marker comes off here via CSSOM. Not for the CSP's sake: the
    // shipped `style-src 'self' 'unsafe-inline'` would allow style="...", and a
    // CSSOM write is not governed by `style-src` either way.
    dom.reportsList.style.setProperty('list-style', 'none');
    // One press, one confirmation. Holding a key makes the operating system
    // send its keydown again, many times a second, with `repeat` set, and
    // Chromium clicks a focused button again on every repeat. With the focus
    // handed to the next report's Retract button (see renderReports), a held
    // Enter on "Retract it" opened that report's confirmation, Cancel closed
    // it, and it opened again until the key came up: five times in ten
    // repeats. The repeats are swallowed, as the deck swallows them.
    dom.reportsList.addEventListener('keydown', function (event) {
      if (event.repeat && event.key === 'Enter') event.preventDefault();
    });

    dom.exportData.addEventListener('click', onExport);
    dom.resetDemo.addEventListener('click', onResetDemo);

    // The delete button unlocks only once the confirmation phrase is exact.
    dom.deleteInput.addEventListener('input', function () {
      clearFieldError(dom.deleteField, dom.deleteError, dom.deleteInput);
      dom.deleteButton.disabled = dom.deleteInput.value.trim().toUpperCase() !== DELETE_PHRASE;
    });
    dom.deleteButton.addEventListener('click', onDeleteAccount);
    // The question a deletion asks is for the person. auth.js and app.js say
    // `zc:leaving` just before the app itself leaves, for the sign-in page
    // when the account signed out or changed in another tab, and for the
    // landing page after this page's own Sign out: the deletion was being
    // made as an account that has gone, and asking would only hold the way
    // out (see holdThePage). The question about a change not saved goes as
    // well, the change being that account's too (see askIfUnsaved). Nor does
    // a refused prompt say anything on a page the app is leaving (see
    // onDeleteAccount).
    window.addEventListener('zc:leaving', function () {
      leaving = true;
      window.removeEventListener('beforeunload', askBeforeLeaving);
    });
    // Leaving with a name or a discovery change not saved asks first. The
    // listener stays for the page's life, as profile.js's does; matches.js
    // adds its own only while it asks, for Firefox's back-forward cache (see
    // startAsking there).
    window.addEventListener('beforeunload', askIfUnsaved);
    // A page the back-forward cache hands back is in use again, as profile.js
    // has it: left set, `leaving` would keep a later refusal from being said,
    // and let a later change go without the question.
    window.addEventListener('pageshow', function (event) {
      if (event.persisted) leaving = false;
    });
  }

  /**
   * Paint every section from the user document.
   * @param {Object} doc UserDoc
   * @returns {void}
   */
  function render(doc) {
    fillAccount(doc);
    fillDiscovery(doc);
    markThemeChoice(themeOf(doc));
    dom.notifications.checked = notificationsOn(doc);
    renderFirebaseState();

    // Mode-specific affordances: the demo reset only exists in demo mode, and
    // the sign-out hint should not promise more than the backend can do.
    const demo = ZC.store.mode !== 'firebase';
    dom.demoTools.classList.toggle('hidden', !demo);
    dom.signoutHint.textContent = demo
      ? 'Ends the demo session in this browser. Your account and its data stay where they are.'
      : 'Ends the session in this browser. Firebase sessions on other devices are not revoked — that needs a server, and this app does not have one.';
  }

  /**
   * Start the page: require an account, then fill and wire the forms.
   * @returns {Promise<void>}
   */
  async function boot() {
    if (!ZC.auth || typeof ZC.auth.requireAuth !== 'function' || !ZC.store) {
      console.error('[zc] settings.js needs auth.js and data-store.js.');
      toast('The app scripts did not all load. Try reloading the page.', 'error');
      return;
    }
    try {
      // Redirects (and never resolves) when signed out.
      const doc = await ZC.auth.requireAuth();
      if (!doc) return;
      me = doc;
      render(me);
      wire();
      sayUnfinishedDeletion();
      if (typeof ZC.auth.onChange === 'function') ZC.auth.onChange(onAccountDoc);
      // Back and Forward. Chromium puts this page's form controls back the way
      // they were left (all but those marked autocomplete=off, such as the
      // delete confirmation), after the `load` event and before `pageshow`, and
      // fires no input event; in demo mode this page has painted from the
      // stored document by then. So the discovery sliders came back where they
      // had been left, unsaved, beside read-outs describing the stored values,
      // and Save wrote the sliders. Painting again from the document makes
      // every control render() paints, and its read-out, show what is stored,
      // as on any other load. The Firebase config box is not one of them: it is
      // filled only while empty, so text typed there and not saved is left as
      // restored, and nothing in it counts until Save. Only after Back or
      // Forward: `pageshow` also ends every ordinary load, where a repaint
      // would undo whatever was changed before it, and Chromium restores
      // nothing on a reload. A page restored whole from the back/forward cache
      // kept its state along with its controls.
      window.addEventListener('pageshow', function (event) {
        const entry = performance.getEntriesByType('navigation')[0];
        if (event.persisted || !entry || entry.type !== 'back_forward') return;
        render(me);
      });
      // Async on purpose: the rest of the page must not wait on this list,
      // and loadReports handles its own failures.
      loadReports();
    } catch (err) {
      console.error('[zc] Settings could not start:', err);
      toast('Could not load your settings. Please reload the page.', 'error');
    }
  }

  // app.js resolves this once the DOM and the first auth state are settled.
  if (ZC.app && typeof ZC.app.onReady === 'function') {
    ZC.app.onReady(function () { return boot(); });
  } else {
    boot();
  }
})();
