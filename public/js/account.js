/* ==========================================================================
   Zero Cost AI Dating — the account page

   The plan and how to stop it, the invite link, the private code that opens
   the same chats somewhere else, and everything held about somebody, to take
   away or to delete. Cancelling is one press and needs no reason; the reason
   is asked for afterwards, and can be left out.
   ========================================================================== */
(function () {
  'use strict';

  const ZC = window.ZC || {};
  const el = ZC.util.el;
  const $ = ZC.util.$;
  const PLANS = ZC.shell.PLAN_NAMES;

  function button(text, kind, act) {
    const node = el('button', { class: 'btn btn-' + kind, text: text, attrs: { type: 'button' }, on: { click: function () { act(node); } } });
    return node;
  }

  /**
   * Why it was refused.
   * @param {Object} said what the server answered
   * @param {boolean} [stopping] whether it was asked to stop a payment, when what
   *   matters is whether they can still be charged
   * @returns {string}
   */
  function because(said, stopping) {
    if (said.error === 'free') return stopping ? 'Nothing is being charged.' : 'That plan has already ended, so it cannot be changed any more.';
    if (said.error !== 'payments') return ZC.api.why(said);
    return stopping ? 'The payment could not be stopped, and nothing was changed. Try again in a minute.'
      : 'The payment service did not answer, so nothing was changed. Try again in a minute.';
  }

  /**
   * A line that says what a press just did, for the eye and for a screen
   * reader. Its words go in once the line is on the page, because a live
   * region that arrives with its words already in it is not read out by
   * every screen reader.
   * @param {Array<Node|string>} parts what it says
   * @returns {HTMLElement}
   */
  function told(parts) {
    const line = el('p', { attrs: { role: 'status' } });
    window.requestAnimationFrame(function () { line.append.apply(line, parts); });
    return line;
  }

  /**
   * Somebody who said they were under 18 in a chat is refused here too. When
   * the server says that may still be put right, the chat's way of putting it
   * right is offered under what was pressed, and the press is made again once
   * it is: nobody should have to go back to a closed chat to keep their plan.
   * When it may not, nothing is offered.
   * @param {HTMLElement} node the button that was refused
   * @returns {void}
   */
  function slip(node) {
    const row = node.closest('.row') || node;
    if (row.nextElementSibling && row.nextElementSibling.hasAttribute('data-slip')) return;
    const fix = el('button', { class: 'btn btn-secondary', text: 'I typed that wrong. I\'m 18 or over', attrs: { type: 'button' } });
    const card = el('div', { class: 'stack stack-sm', attrs: { 'data-slip': '' } }, [
      told(['You said you are under 18 in a chat, so the chats are closed on this browser and plans can\'t be kept or bought.']),
      el('div', { class: 'row' }, [fix])
    ]);
    fix.addEventListener('click', async function () {
      ZC.ui.setBusy(fix, true, 'Saving…');
      const said = await ZC.api.ask('/adult', { adult: true });
      ZC.ui.setBusy(fix, false);
      if (!said.ok) { ZC.ui.toast(ZC.api.why(said), 'error'); return; }
      card.remove();
      if (node.isConnected) node.click();
    });
    row.after(card);
  }

  /** Ask, with the button busy meanwhile, and say so if it was refused. */
  async function press(node, path, body, busy) {
    ZC.ui.setBusy(node, true, busy);
    const said = await ZC.api.ask(path, body);
    ZC.ui.setBusy(node, false);
    if (said.error === 'age' && said.mayCorrect === true) slip(node);
    else if (!said.ok) ZC.ui.toast(because(said, path === '/cancel'), 'error');
    return said;
  }

  async function copy(text, done) {
    try { await navigator.clipboard.writeText(text); ZC.ui.toast(done, 'success'); } catch (err) { ZC.ui.toast('This browser would not copy it. Select it and copy it by hand.', 'info'); }
  }

  /* ------------------------------------------------------------------------
     Plan
     ------------------------------------------------------------------------ */

  /** Stripe's own page: the card, what was paid, and changing plan. */
  function receipts(me) {
    return me.paying ? button('Card and receipts', 'ghost', async function (node) {
      const said = await press(node, '/billing', {}, 'Opening…');
      if (said.ok && said.url) window.location.assign(said.url);
    }) : null;
  }

  /**
   * @param {Object} me what the server said about this visitor
   * @param {string} [done] 'cancelled' or 'kept', when a press on this page just did that
   */
  function drawPlan(me, done) {
    const justCancelled = done === 'cancelled';
    const name = PLANS[me.plan];
    const lines = el('ul', { class: 'plain-list' }, ZC.shell.planLines(me.limits).map(function (l) { return el('li', { text: l }); }));
    const used = el('p', { class: 'text-muted', text: me.left + ' of today\'s ' + me.cap + ' messages left.' });
    const parts = [el('p', { class: 'plan-now', text: name })];
    const ended = [el('strong', { text: 'Cancelled.' }), ' ' + name + ' stays on until ' + ZC.shell.day(me.until) + ', and nothing more will be charged. After that you are on Free, and your chats stay.'];

    if (me.plan === 'free') {
      // Cancelled with nothing left to run: there is no last day to name.
      if (justCancelled) parts.push(told([el('strong', { text: 'Cancelled.' }), ' You are on Free, and nothing more will be charged.']));
      parts.push(used, lines, el('div', { class: 'row' }, [button('See the bigger plans', 'secondary', function () { ZC.shell.offer(); })]));
      if (me.paying && !justCancelled) parts.push(stillCharged());
    } else if (me.cancelled) {
      parts.push(
        justCancelled ? told(ended) : el('p', {}, ended),
        used,
        el('div', { class: 'row' }, [button('Keep ' + name + ' after all', 'secondary', async function (node) {
          const said = await press(node, '/resume', {}, 'Saving…');
          if (said.ok) drawPlan(said.me, 'kept');
        }), receipts(me)])
      );
      if (justCancelled) parts.push(reason());
    } else {
      if (done === 'kept') parts.push(told([el('strong', { text: 'Kept.' }), ' ' + name + ' carries on as it was.']));
      parts.push(
        me.owing
          ? el('p', { class: 'notice notice-warn', text: 'Your last payment did not go through. You keep ' + name + ' until ' + ZC.shell.day(me.until) + ' while it is tried again. To use another card, press "Card and receipts".' })
          : el('p', { text: (me.given ? 'It runs until ' : 'It renews on ') + ZC.shell.day(me.until) + '.' }),
        used, lines,
        el('div', { class: 'row' }, [
          button('Cancel ' + name, 'secondary', async function (node) {
            const said = await press(node, '/cancel', {}, 'Cancelling…');
            if (said.ok) drawPlan(said.me, 'cancelled');
          }),
          receipts(me)
        ]),
        el('p', { class: 'field-hint', text: me.owing ? 'One press cancels it. ' + name + ' ends straight away, and you are not charged again.' : 'One press cancels it. You keep ' + name + ' until ' + ZC.shell.day(me.until) + ' and are not charged again.' })
      );
    }
    $('#plan-body').replaceChildren.apply($('#plan-body'), parts);
    // The button that was pressed has just been taken away with the rest, and
    // the focus would fall to the top of the document. The heading keeps the
    // person where they were, and the line above says what happened. Not the
    // new button: it does the opposite of the last one, and a second Enter
    // there would undo what the first did.
    if (done) $('#plan-title').focus({ preventScroll: true });
  }

  /**
   * On Free, and known to the payment service. A card that was declined may
   * still be tried, or a payment just made not have been heard of. They may
   * also never have paid, and pressing it then says so.
   */
  function stillCharged() {
    const says = el('p', { attrs: { role: 'status' }, text: 'You have been to the payment page before. If you are still being charged, this stops it.' });
    const stop = button('Stop any payments', 'secondary', async function () {
      ZC.ui.setBusy(stop, true, 'Stopping…');
      const said = await ZC.api.ask('/cancel', {});
      ZC.ui.setBusy(stop, false);
      if (said.ok) { drawPlan(said.me, 'cancelled'); return; }
      says.textContent = because(said, true);
      if (said.error === 'free') stop.remove();
    });
    return el('div', { class: 'stack stack-sm' }, [says, el('div', { class: 'row' }, [stop])]);
  }

  /** After it is done, never before: nobody has to explain themselves to leave. */
  function reason() {
    const input = el('input', { class: 'input', attrs: { type: 'text', id: 'why', maxlength: 300 } });
    const form = el('form', { class: 'stack stack-sm' }, [
      el('label', { class: 'field-label', text: 'Was something wrong? (optional)', attrs: { for: 'why' } }),
      el('div', { class: 'join' }, [input, el('button', { class: 'btn btn-secondary', text: 'Send', attrs: { type: 'submit' } })])
    ]);
    form.addEventListener('submit', async function (event) {
      event.preventDefault();
      if (!input.value.trim()) return;
      const said = await press($('button', form), '/reason', { reason: input.value }, 'Sending…');
      if (said.ok) form.replaceChildren(el('p', { text: 'Thank you. The owner reads these.', attrs: { role: 'status' } }));
    });
    return form;
  }

  /* ------------------------------------------------------------------------
     Invite, name and code
     ------------------------------------------------------------------------ */

  function drawInvite(me) {
    const link = ZC.shell.url('') + '?i=' + me.invite;
    const gives = me.inviteGives;
    const box = el('input', { class: 'input', attrs: { type: 'text', readonly: true, value: link, 'aria-label': 'Your invite link' } });
    $('#invite-body').replaceChildren(
      el('p', { text: 'When a friend opens your link and says something to a companion, you both get ' + gives.messages + ' extra messages a day for ' + gives.days + ' days. That works for up to 10 friends.' }),
      el('div', { class: 'join' }, [box, button('Copy', 'secondary', function () { copy(link, 'Link copied.'); })]),
      navigator.share ? el('div', { class: 'row' }, [button('Share it', 'ghost', function () {
        navigator.share({ title: 'Zero Cost AI Dating', text: 'AI companions with a life of their own. Free, no sign-up, 18 and over.', url: link }).catch(function () { /* changed their mind */ });
      })]) : '',
      me.bonus ? el('p', { text: 'You have ' + me.bonus + ' extra messages a day until ' + ZC.shell.day(me.bonusUntil) + '.' }) : ''
    );
  }

  $('#name-form').addEventListener('submit', async function (event) {
    event.preventDefault();
    const said = await ZC.api.ask('/me', { name: $('#name-text').value });
    $('#name-note').textContent = said.ok ? (said.me.name ? 'Saved. They will call you ' + said.me.name + '.' : 'Saved. They will not use a name.')
      : said.error === 'name' ? 'That can\'t be used as a name.' : ZC.api.why(said);
    if (said.ok) $('#name-text').value = said.me.name || '';
  });

  let coded = false;
  function drawCode(has) {
    coded = has;
    $('#code-had').classList.toggle('hidden', !has);
    $('#code-new').textContent = has ? 'Make a new one' : 'Make a code';
  }

  $('#code-new').addEventListener('click', async function () {
    if (coded && !(await ZC.ui.confirm('The code you have now stops working straight away. If you wrote it down anywhere, you will need to write down the new one.',
      { title: 'Make a new code?', confirmLabel: 'Make a new one' }))) return;
    const said = await press($('#code-new'), '/backup', {}, 'Making it…');
    if (!said.ok) return;
    $('#code-text').textContent = said.code;
    $('#code-shown').classList.remove('hidden');
    drawCode(true);
  });
  $('#code-copy').addEventListener('click', function () { copy($('#code-text').textContent, 'Code copied. Keep it somewhere safe.'); });

  $('#code-form').addEventListener('submit', async function (event) {
    event.preventDefault();
    const node = $('button', $('#code-form'));
    const typed = $('#code-in').value;
    $('#code-wrong').textContent = '';
    if (typed.replace(/[^a-z0-9]/gi, '').length !== 20) { $('#code-wrong').textContent = 'A code has 20 letters and numbers.'; return; }
    if (ZC.api.known()) {
      const sure = await ZC.ui.confirm('This browser will switch to the chats the code opens. Make a code for the ones you have here first if you want to come back to them.',
        { title: 'Switch to other chats?', confirmLabel: 'Switch' });
      if (!sure) return;
    }
    ZC.ui.setBusy(node, true, 'Opening…');
    const said = await ZC.api.ask('/restore', { code: typed });
    ZC.ui.setBusy(node, false);
    // The server counts only the codes that open nothing, so past its limit a
    // wrong one is refused unread and the right one still works.
    if (!said.ok) {
      $('#code-wrong').textContent = said.error === 'code' ? 'That code does not open anything. Check it, or it may have been replaced by a newer one.'
        : said.error === 'slow' ? 'That code does not open anything. So many wrong codes have been tried from here today that wrong ones are paused until tomorrow, but the right code still works.'
          : ZC.api.why(said);
      return;
    }
    ZC.api.take(said.token);
    window.location.href = 'chat.html';
  });

  /* ------------------------------------------------------------------------
     Data
     ------------------------------------------------------------------------ */

  $('#data-get').addEventListener('click', async function () {
    const node = $('#data-get');
    const said = await press(node, '/export', undefined, 'Collecting it…');
    if (!said.ok) return;
    const { ok, status, ...held } = said;
    const link = el('a', { attrs: { href: URL.createObjectURL(new Blob([JSON.stringify(held, null, 2)], { type: 'application/json' })), download: 'my-companion-chats.json' } });
    document.body.appendChild(link);
    link.click();
    link.remove();
  });

  $('#data-delete').addEventListener('click', async function () {
    const sure = await ZC.ui.confirm('Every chat, everything your companions remember, the ones you made, your plan and your code are deleted now, on every device. It cannot be undone.',
      { title: 'Delete everything?', confirmLabel: 'Delete everything', variant: 'danger' });
    if (!sure) return;
    // Busy while it works, which can take a while when a payment has to be
    // stopped first: otherwise nothing showed it was under way, and a second
    // press asked the same question again.
    const node = $('#data-delete');
    ZC.ui.setBusy(node, true, 'Deleting…');
    const said = await ZC.api.ask('/delete', { sure: true });
    if (!said.ok) {
      ZC.ui.setBusy(node, false);
      ZC.ui.toast(said.error === 'cancel' ? 'Cancel your plan first, so you are not charged again. It is one press, at the top of this page.'
        : said.error === 'payments' ? 'Nothing was deleted, because a payment could not be stopped. Try again in a minute.' : ZC.api.why(said), 'error');
      return;
    }
    ZC.api.leave();
    try { window.sessionStorage.setItem('zc.companion.deleted', 'yes'); } catch (err) { /* it is deleted all the same */ }
    window.location.href = 'index.html';
  });

  /* ------------------------------------------------------------------------
     Who is here
     ------------------------------------------------------------------------ */

  /**
   * The private code's part, shown in the same step as what goes above it.
   * Shown from the start, it was pushed down the page when the rest arrived:
   * 307px by the card for somebody new, a layout shift of 0.15 at 390x844,
   * and further by the plan for somebody known.
   */
  function showCode() {
    $('#code').classList.remove('hidden');
    // The part named in the address was not there when the browser looked.
    const part = window.location.hash && document.getElementById(window.location.hash.slice(1));
    if (part) part.scrollIntoView();
  }

  function draw(me) {
    $('#acc-start').replaceChildren();
    ['#acc', '#acc-data', '#code-make'].forEach(function (id) { $(id).classList.remove('hidden'); });
    $('#owner-link').classList.toggle('hidden', !me.owner);
    $('#name-text').value = me.name || '';
    drawPlan(me);
    drawInvite(me);
    drawCode(me.account);
    showCode();
  }

  async function open() {
    if (!ZC.api.known()) {
      $('#acc-start').replaceChildren(ZC.shell.startCard({
        title: 'Nothing here yet', text: 'Your account starts with your first chat. Every companion is an AI character. You need to be 18 or over.',
        done: function () { window.location.href = 'companions.html'; }
      }));
      showCode();
      return;
    }
    const said = await ZC.api.ask('/me');
    if (said.ok) draw(said.me);
    else if (said.error === 'who') open();
    else {
      $('#acc-start').replaceChildren(el('div', { class: 'empty' }, [el('p', { text: ZC.api.why(said) }), button('Try again', 'primary', open)]));
      showCode();
    }
  }
  open();
})();
