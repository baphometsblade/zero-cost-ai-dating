/* The chat from a keyboard and on a phone: where the focus goes when a
   conversation opens and when it is left, a phone's keyboard that stays up
   from one message to the next, the link past the header on every page that
   draws the companions' shell, and the one main heading at either width.

   Against the server's own code with its database in memory, as in 16-chat. */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const PUBLIC = path.join(__dirname, '..', '..', 'public');

/** Every page that loads js/shell.js, read from the files, so a new one is checked too. */
function shellPages() {
  const inside = function (dir) {
    return fs.readdirSync(path.join(PUBLIC, dir)).filter(function (name) { return /\.html$/.test(name); })
      .map(function (name) { return dir ? dir + '/' + name : name; });
  };
  return inside('').concat(inside('companions')).filter(function (name) {
    return /js\/shell\.js/.test(fs.readFileSync(path.join(PUBLIC, name), 'utf8'));
  });
}

module.exports = {
  title: 'Chat: the focus, the keyboard and the headings',
  viewports: ['mobile', 'desktop'],

  async run(t, shared, ctx) {
    const h = ctx.harness;
    const dev = await import(pathToFileURL(path.join(__dirname, '..', '..', 'server', 'dev', 'serve.mjs')).href);
    const back = await dev.devApi();
    const server = await h.startServer(undefined, { api: { dev: dev, handle: back.handle } });
    const phone = ctx.viewport.key === 'mobile';
    // A phone's touch screen on the narrow one, so a tap is a tap.
    const session = await h.openSession(shared.context().browser(), ctx.viewport, { serviceWorkers: 'block', touch: phone });
    const page = session.page;

    const box = '.chat-input';
    const settled = function () {
      return page.waitForFunction(function () {
        const foot = document.querySelector('.chat-foot');
        return foot && /left today/.test(foot.textContent) && !document.querySelector('[data-waiting]');
      });
    };
    const openChat = async function (uid) {
      await page.goto(server.origin + '/chat.html?with=' + uid, { waitUntil: 'load' });
      await settled();
    };
    /** What has the focus, in a few words. */
    const focused = function () {
      return page.evaluate(function () {
        const a = document.activeElement;
        const name = (a.getAttribute('aria-label') || a.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 30);
        return a.tagName + (a.id ? '#' + a.id : '') + (a.className && typeof a.className === 'string' ? '.' + a.className.split(' ')[0] : '') + ' "' + name + '"';
      });
    };
    const said = function (words) {
      return page.waitForFunction(function (w) {
        return Array.from(document.querySelectorAll('.chat-log .msg-me:not(.is-pending) .msg-text')).some(function (m) { return m.textContent === w; }) &&
          !document.querySelector('[data-waiting]');
      }, words);
    };
    // The main headings as the browser's own accessibility tree has them, which
    // is what a screen reader is given: an aria-level counts there, and a
    // heading in a pane that is not shown does not.
    const cdp = await session.context.newCDPSession(page);
    const headings = async function () {
      const tree = await cdp.send('Accessibility.getFullAXTree');
      return tree.nodes.filter(function (node) {
        return !node.ignored && node.role && node.role.value === 'heading' &&
          (node.properties || []).some(function (p) { return p.name === 'level' && p.value.value === 1; });
      }).map(function (node) { return node.name ? node.name.value : ''; });
    };

    try {
      await page.goto(server.origin + '/chat.html?with=maya-okonkwo', { waitUntil: 'load' });
      await page.click('.start-card .btn-primary');
      await settled();
      await openChat('devin-alvarez');

      /* ---- one main heading, and on a phone it names the conversation ---- */

      const narrow = { width: 390, height: 844 };
      const wide = { width: 1280, height: 800 };
      // A change of width is told to the page with the next frame drawn.
      const resize = async function (size) {
        await page.setViewportSize(size);
        await page.evaluate(function () { return new Promise(function (done) { requestAnimationFrame(function () { requestAnimationFrame(done); }); }); });
      };
      const here = await headings();
      await resize(phone ? wide : narrow);
      const there = await headings();
      await resize(phone ? narrow : wide);
      const again = await headings();
      const byWidth = phone ? { narrow: here, wide: there } : { narrow: there, wide: here };
      t.check('with a chat open, a phone has one main heading and it names the conversation, and a wide window keeps "Chats" as its only one, also after a resize',
        byWidth.narrow.join() === 'Devin' && byWidth.wide.join() === 'Chats' && again.join() === here.join(), JSON.stringify({ byWidth: byWidth, back: again }));

      /* ---- the send button leaves the focus in the box ---- */

      if (phone) {
        await page.tap(box);
        await page.keyboard.type('Hello from a phone');
        await page.tap('.chat-send');
      } else {
        await page.click(box);
        await page.keyboard.type('Hello from a phone');
        await page.click('.chat-send');
      }
      await said('Hello from a phone');
      const afterPress = await focused();
      await page.fill(box, 'And one from the keys');
      await page.focus('.chat-send');
      await page.keyboard.press('Enter');
      await said('And one from the keys');
      const name = await page.locator('.chat-send').getAttribute('aria-label');
      t.check(phone ? 'tapping Send keeps the focus in the box, so a phone\'s keyboard stays up, and Enter on the button still sends'
        : 'clicking Send keeps the focus in the box, and Enter on the button still sends',
      /^TEXTAREA\.chat-input/.test(afterPress) && name === 'Send' && await page.inputValue(box) === '', JSON.stringify({ focus: afterPress, name: name }));

      /* ---- opening a chat from the list, and leaving it ---- */

      await page.goto(server.origin + '/chat.html', { waitUntil: 'load' });
      await page.waitForSelector('.match-row:has-text("Maya")');
      await page.focus('.match-row:has-text("Maya")');
      await page.keyboard.press('Enter');
      await page.waitForFunction(function () { const n = document.querySelector('#chat-name'); return n && n.textContent === 'Maya'; });
      const opened = await focused();
      await settled();
      const stayed = await focused();
      // Back to the list, and the list is read again and drawn again under the focus.
      const listed = page.waitForResponse(function (res) { return /\/api\/chats(\?|$)/.test(new URL(res.url()).pathname + new URL(res.url()).search); });
      if (phone) {
        await page.focus('.chat-back');
        await page.keyboard.press('Enter');
      } else {
        await page.goBack();
      }
      await page.waitForFunction(function () { return !document.querySelector('#chat-name'); });
      await listed;
      await page.waitForTimeout(300);
      const left = await page.evaluate(function () {
        const a = document.activeElement;
        return { row: a.matches('.match-row') ? a.getAttribute('href') : null, focus: a.tagName + '.' + a.className };
      });
      t.check('opening a chat from the list puts the focus on its name, and leaving it puts it back on that chat\'s row',
        /^H2#chat-name/.test(opened) && /^H2#chat-name/.test(stayed) && left.row === '?with=maya-okonkwo', JSON.stringify({ opened: opened, stayed: stayed, left: left }));

      /* ---- a way past the header on every page that has one ---- */

      const pages = shellPages();
      const missing = [];
      for (const name of pages) {
        await page.goto(server.origin + '/' + name, { waitUntil: 'load' });
        await page.waitForSelector('[data-zc-nav]', { state: 'attached' });
        await page.keyboard.press('Tab');
        const first = await page.evaluate(function () {
          const a = document.activeElement;
          const r = a.getBoundingClientRect();
          return {
            skip: a.matches('a.skip-link') && a.textContent === 'Skip to content' && a === document.body.firstElementChild,
            seen: r.width > 40 && r.height > 20 && r.top >= 0 && r.left >= 0 && r.right <= window.innerWidth
          };
        });
        // Enter on anything else, such as the header's first link, would go off to another page.
        if (!first.skip) { missing.push(name + ' ' + JSON.stringify(first)); continue; }
        const was = page.url();
        await page.keyboard.press('Enter');
        const landed = await page.evaluate(function () { const main = document.getElementById('main'); return Boolean(main) && main.contains(document.activeElement); });
        if (!first.seen || !landed || page.url() !== was) missing.push(name + ' ' + JSON.stringify(Object.assign(first, { landed: landed, url: page.url().replace(server.origin, '') })));
      }
      await openChat('maya-okonkwo');
      await page.evaluate(function () { document.activeElement.blur(); window.scrollTo(0, 0); });
      await page.keyboard.press('Tab');
      const toBox = /^A\.skip-link/.test(await focused()) ? await page.keyboard.press('Enter').then(focused) : 'no skip link';
      t.check('every page with the companions\' header starts with a link past it, out of sight until it has the focus, and in a chat it goes to the box a message is typed in',
        pages.length > 40 && missing.length === 0 && /^TEXTAREA\.chat-input/.test(toBox), JSON.stringify({ pages: pages.length, missing: missing.slice(0, 3), chat: toBox }));

      t.check('no errors on the way', session.errors.length === 0, session.errors.slice(0, 4).join(' | '));
    } finally {
      await session.context.close();
      await server.stop();
    }
  }
};
