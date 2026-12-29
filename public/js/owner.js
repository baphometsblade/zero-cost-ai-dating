/* ==========================================================================
   Zero Cost AI Dating — the owner's page

   Where visitors stop, what makes them look at a bigger plan, what has been
   reported, and who asked to be told when plans open. Everything here comes
   from the server, which gives it to one person: whoever entered the owner
   code. Nobody's chats are shown, except a message somebody chose to report.
   ========================================================================== */
(function () {
  'use strict';

  const ZC = window.ZC || {};
  const el = ZC.util.el;
  const $ = ZC.util.$;
  const body = $('#own-body');

  /** The road from the front page to a plan, in order. */
  const ROAD = [
    ['landing', 'Opened the front page'], ['browse', 'Browsed the companions'], ['profile', 'Opened a companion\'s page'], ['start', 'Tapped start'],
    ['open', 'Opened a chat'], ['first_message', 'Sent a first message'], ['limit', 'Reached a limit'], ['offer', 'Looked at bigger plans'], ['waitlist', 'Joined the waiting list']
  ];
  const ALSO = [
    ['date', 'Went on a date'], ['made', 'Made a companion'], ['invited', 'Came from an invite'], ['backup', 'Made a private code'], ['cancel', 'Cancelled a plan'],
    ['declined', 'Messages the filter turned away'], ['crisis', 'Times the crisis lines were shown'],
    ['harmed', 'Times the lines for somebody who was hurt were shown'], ['age_stop', 'Closed for being under 18']
  ];
  const WHY = { sexual: 'Sexual', hurtful: 'Hurtful', underage: 'Seemed under 18', dangerous: 'Dangerous advice', wrong: 'Pretended to be real', other: 'Something else' };

  const num = function (n) { return Number(n || 0).toLocaleString(); };
  const mb = function (bytes) { return num(Math.round(bytes / 1048576)) + ' MB'; };
  const part = function (title, inside) { return el('section', { class: 'acc-part' }, [el('h2', { text: title })].concat(inside)); };

  function bars(rows, steps) {
    const most = Math.max.apply(null, [1].concat(rows.map(function (r) { return steps[r[0]] || 0; })));
    return el('div', { class: 'own-steps' }, rows.map(function (r) {
      const n = steps[r[0]] || 0;
      return el('div', { class: 'own-step' }, [
        el('span', { text: r[1] }), el('span', {}, [n ? el('span', { class: 'own-bar', style: { width: Math.max(1, Math.round(n / most * 100)) + '%' } }) : null]), el('b', { text: num(n) })
      ]);
    }));
  }

  /**
   * The reports, and how many there are in all when that is more than the
   * server sends at once.
   * @param {Object} said what the server answered
   * @param {Function} again fetches the page, for the next ones
   */
  function reports(said, again) {
    if (!said.reports.length) return [el('p', { text: 'None open.' })];
    let shown = said.reports.length;
    const rest = said.openReports - shown;
    const count = rest > 0 ? el('p', { class: 'text-muted', attrs: { role: 'status' } }) : null;
    const tell = function () { if (count) count.textContent = 'Showing ' + num(shown) + ' of ' + num(shown + rest) + ' open reports.'; };
    tell();
    return [count].concat(said.reports.map(function (r) {
      return report(r, function () {
        shown -= 1;
        if (count && !shown) again(); else tell();
      });
    }));
  }

  function report(r, done) {
    const row = el('article', { class: 'own-report' }, [
      el('p', {}, [el('strong', { text: WHY[r.reason] || r.reason }), ', about ' + r.companion + ', ' + ZC.shell.day(r.at)]),
      r.body ? el('blockquote', { class: 'report-quote', text: r.body }) : null,
      r.details ? el('p', { text: 'They wrote: ' + r.details }) : null,
      el('div', { class: 'row' }, [el('button', {
        class: 'btn btn-secondary btn-sm', text: 'Mark as dealt with', attrs: { type: 'button' },
        on: { click: async function (event) {
          // Busy, so a double click asks once. A report that is not open any
          // more was dealt with in another tab, which is as good as here.
          const node = event.currentTarget;
          ZC.ui.setBusy(node, true, 'Saving…');
          const said = await ZC.api.ask('/owner/report', { id: r.id });
          ZC.ui.setBusy(node, false);
          if (said.ok || (said.status === 404 && said.error === 'id')) { row.remove(); done(); } else ZC.ui.toast(ZC.api.why(said), 'error');
        } }
      })])
    ]);
    return row;
  }

  async function waiting(node) {
    ZC.ui.setBusy(node, true, 'Fetching…');
    const said = await ZC.api.ask('/owner/waitlist');
    ZC.ui.setBusy(node, false);
    if (!said.ok) { ZC.ui.toast(ZC.api.why(said), 'error'); return; }
    ZC.ui.modal({
      title: 'Waiting for a plan',
      body: said.waitlist.length ? el('textarea', { class: 'textarea', attrs: { rows: 12, readonly: true, 'aria-label': 'Email addresses' }, text: said.waitlist.map(function (w) { return w.email + ', ' + w.plan + ', ' + w.at.slice(0, 10); }).join('\n') })
        : el('p', { text: 'Nobody yet.' }),
      actions: [{ id: 'close', label: 'Close', variant: 'primary' }]
    });
  }

  /**
   * @param {number} days how far back
   * @param {boolean} [menu] the days menu was changed, and has the focus back once the page is drawn again
   */
  async function draw(days, menu) {
    const said = await ZC.api.ask('/owner?days=' + days);
    if (said.status === 404 || said.status === 401) { $('#own-form').classList.remove('hidden'); body.replaceChildren(); return; }
    if (!said.ok) { body.replaceChildren(el('p', { text: ZC.api.why(said) })); return; }
    $('#own-form').classList.add('hidden');
    $('#own-lead').textContent = 'The last ' + days + ' days, in UTC. Nobody\'s chats are shown here, only messages people reported.';

    const spent = function (kind) { return said.days.filter(function (d) { return d.kind === kind; }); };
    const today = new Date().toISOString().slice(0, 10);
    const now = spent('chat').find(function (d) { return d.day === today; }) || { units: 0, cost: 0 };
    const plans = Object.keys(said.paying).map(function (p) { return num(said.paying[p]) + ' ' + p; }).join(', ') || 'None';
    const nums = [
      ['People, ever', num(said.people)], ['Here today', num(said.activeToday)], ['New in ' + days + ' days', num(said.newPeople)],
      ['On a bigger plan', plans], ['Of those, cancelled', num(said.cancelled)], ['Waiting list', num((said.waiting.plus || 0) + (said.waiting.action || 0))],
      ['Messages today', num(now.units)], ['Database', mb(said.database) + ' of ' + mb(said.databaseMax)]
    ];
    const full = said.database > said.databaseMax * 0.8;

    body.replaceChildren(
      el('div', { class: 'stack-lg' }, [
        el('label', { class: 'row' }, ['Show the last ', el('select', { class: 'select', attrs: { id: 'own-days' }, on: { change: function (e) { draw(Number(e.target.value), true); } } }, [7, 30, 90].map(function (d) {
          return el('option', { text: d + ' days', attrs: { value: d, selected: d === days } });
        }))]),
        el('dl', { class: 'own-nums' }, nums.map(function (n) { return el('div', {}, [el('dt', { text: n[0] }), el('dd', { text: n[1] })]); })),
        full ? el('p', { class: 'notice notice-warn', text: 'The database is nearly full. Once it is, nothing new can be saved, so nobody can start or chat. What to do is in docs/SERVER.md, under "When something runs out".' }) : null,
        said.chat === 'ai'
          ? el('p', { text: 'Replies are written by AI. Today they have used ' + num(Math.round(now.cost)) + ' of the ' + num(said.neurons) + ' free units set aside for chat; past that, the simple replies take over until midnight UTC.' })
          : el('p', { class: 'notice notice-warn', text: 'Replies are the simple ones: no AI key is set on the server.' }),
        part('Where people stop', [
          el('p', { class: 'text-muted', text: 'Visits to pages, and looking at bigger plans, are counted once a day for each browser. The rest are counted every time.' }), bars(ROAD, said.steps)
        ]),
        part('What else they did', [bars(ALSO, said.steps)]),
        part('Who gets talked to', [said.companions.length ? bars(said.companions.map(function (c) { return [c.uid, c.uid + ', ' + num(c.people) + (Number(c.people) === 1 ? ' person' : ' people')]; }),
          Object.fromEntries(said.companions.map(function (c) { return [c.uid, Number(c.turns)]; }))) : el('p', { text: 'Nobody has chatted yet.' })]),
        part('Reports to look at', reports(said, function () { draw(days); })),
        part('Why people cancelled', said.reasons.length ? [el('ul', { class: 'plain-list' }, said.reasons.map(function (r) { return el('li', { text: r.plan + ': ' + r.reason }); }))] : [el('p', { text: 'Nobody has said.' })]),
        part('Waiting list', [el('p', { text: num(said.waiting.plus) + ' for Plus, ' + num(said.waiting.action) + ' for Action. They were promised one email when plans open.' }),
          el('div', { class: 'row' }, [el('button', { class: 'btn btn-secondary', text: 'Show the addresses', attrs: { type: 'button' }, on: { click: function (e) { waiting(e.currentTarget); } } })])]),
        part('See a plan for yourself', [
          el('p', { text: 'This changes your own plan for a month, and nobody else\'s. You are on ' + ZC.shell.PLAN_NAMES[said.plan] + '.' }),
          el('div', { class: 'row' }, ['free', 'plus', 'action'].filter(function (p) { return p !== said.plan; }).map(function (p) {
            return el('button', { class: 'btn btn-secondary btn-sm', text: 'Try ' + ZC.shell.PLAN_NAMES[p], attrs: { type: 'button' }, on: { click: async function () {
              const answer = await ZC.api.ask('/owner/plan', { plan: p });
              if (answer.ok) draw(days); else ZC.ui.toast(ZC.api.why(answer), 'error');
            } } });
          }))
        ])
      ])
    );
    // The arrow keys change a closed menu as they go, and the menu they were
    // pressed in has just been drawn again: without the focus back on the new
    // one the next arrow went to the page.
    if (menu) $('#own-days').focus();
  }

  $('#own-form').addEventListener('submit', async function (event) {
    event.preventDefault();
    const node = $('button', $('#own-form'));
    $('#own-problem').textContent = '';
    ZC.ui.setBusy(node, true, 'Checking…');
    const known = ZC.api.known() ? { ok: true } : await ZC.api.start();
    const said = known.ok ? await ZC.api.ask('/owner/claim', { code: $('#own-code').value }) : known;
    ZC.ui.setBusy(node, false);
    if (said.ok) draw(30);
    else $('#own-problem').textContent = said.error === 'code' ? 'That is not the code, or it has been used.' : ZC.api.why(said);
  });

  // Anybody else is not refused, only asked for the code.
  (async function () {
    const said = ZC.api.known() ? await ZC.api.ask('/me') : null;
    if (said && (said.status === 0 || (said.ok && said.me.owner))) draw(30);
    else $('#own-form').classList.remove('hidden');
  })();
})();
