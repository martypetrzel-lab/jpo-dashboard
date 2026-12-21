import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
const consentSource = readFileSync(new URL('../public/fw-visit-analytics.js', import.meta.url), 'utf8');
const collectorSource = readFileSync(new URL('../public/fw-analytics-collector.js', import.meta.url), 'utf8');
const site = 'https://firewatchcz.cz';
function fixture(initial = null, search = '') {
  const handlers = {}, frames = [], cookieWrites = [], contributions = [];
  let observer, saved = initial;
  function element(tag) {
    return {
      tag, children: [], events: {},
      setAttribute(n, v) { this[n] = v; },
      removeAttribute(n) { delete this[n]; },
      showModal: tag === 'dialog' ? function(){this.open=true;this.modal=true;} : undefined,
      close: tag === 'dialog' ? function(){this.open=false;} : undefined,
      append(...items) { this.children.push(...items); },
      addEventListener(n, listener) { this.events[n] = listener; },
      focus() {},
      remove() { this.removed = true; },
      contentWindow: tag === 'iframe' ? { postMessage(m, origin) { contributions.push({ m, origin }); } } : undefined,
    };
  }
  const doc = {
    createElement: element,
    body: element('body'),
    referrer: 'https://example.test/private/path?email=someone',
    get cookie() { return 'other=abc; _ga=hello; _ga_RXWP1K2FN3=hello'; },
    set cookie(v) { cookieWrites.push(v); },
  };
  const append = doc.body.append;
  doc.body.append = function(...items) { append.call(this, ...items); frames.push(...items.filter(i => i.tag === 'iframe')); };
  const window = { addEventListener(n, listener) { handlers[n] = listener; } };
  const localStorage = { getItem() { return saved; }, setItem(k, v) { saved = v; } };
  const location = new URL(site + '/' + search);
  runInNewContext(consentSource, { window, document: doc, URL, location, localStorage, MutationObserver: class {
    constructor(fn) { observer = fn; }
    observe() {}
  } });
  const [panel, settings] = doc.body.children[0].children;
  const [reject, accept] = panel.children.at(-1).children;
  return { frames, ready() { handlers.message({ origin: site, source: frames.at(-1).contentWindow, data: 'firewatch:collector-ready' }); },
    cookieWrites, contributions, observe: observer, location, reject, accept, settings, panel,
    get saved() { return JSON.parse(saved)?.value; } };
}
test('consent: no collector before consent or after rejection; withdrawal removes it', () => {
  const app = fixture();
  assert.equal(app.frames.length, 0);
  assert.equal(app.panel.hidden, false);
  assert.equal(app.panel.tag,'dialog');
  assert.equal(app.panel.modal,true);
  app.reject.events.click();
  assert.equal(app.saved, 'reject');
  assert.equal(app.frames.length, 0);
  assert.equal(app.panel.hidden, true);
  assert.equal(app.panel.open,false);
  app.settings.events.click();
  app.accept.events.click();
  assert.equal(app.saved, 'accept');
  assert.equal(app.frames.length, 1);
  assert.equal(app.frames[0].referrerPolicy, 'no-referrer');
  app.ready();
  assert.equal(app.contributions[0].m.referrer, 'https://example.test/');
  app.settings.events.click();
  app.reject.events.click();
  assert.equal(app.frames[0].removed, true);
  assert.equal(app.cookieWrites.filter(c => c.startsWith('other')).length, 0);
  assert.equal(app.cookieWrites.filter(c => c.startsWith('_ga=')).length, 4);
  app.location.search = '?view=map';
  app.observe();
  assert.equal(app.contributions.length, 1);
});
test('stored choice does not prompt again; Escape lets first-time visitors continue without analytics',()=>{
  const existing=fixture(JSON.stringify({value:'reject',until:Date.now()+50000}));
  assert.equal(existing.panel.hidden,true);
  assert.equal(existing.frames.length,0);
  const fresh=fixture();
  let prevented=false;
  fresh.panel.events.cancel({preventDefault(){prevented=true;}});
  assert.equal(prevented,true);
  assert.equal(fresh.panel.hidden,true);
  assert.equal(fresh.saved,'reject');
  assert.equal(fresh.frames.length,0);
});
test('route events only describe known public views; queries and duplicate updates are discarded', () => {
  const app = fixture(JSON.stringify({ value: 'accept', until: Date.now() + 50000 }), '?view=regions&story=long-token&email=private');
  app.ready();
  assert.equal(app.contributions[0].m.path, '/?view=regions');
  app.location.search = '?view=regions&q=new&person=private';
  app.observe();
  assert.equal(app.contributions.length, 1);
  app.location.search = '?view=map&email=private';
  app.observe();
  assert.equal(app.contributions[1].m.path, '/?view=map');
  assert.equal(app.contributions[1].m.referrer, site + '/?view=regions');
  app.location.search = '?view=admin&email=private';
  app.observe();
  assert.equal(app.frames[0].removed, true);
  assert.equal(app.contributions.length, 2);
});
test('collector defers loading Google until a validated parent message', () => {
  let onMessage;
  const calls = [], loads = [];
  const parent = { postMessage(...a) { calls.push(a); } };
  const window = { parent, addEventListener(n, f) { onMessage = f; } };
  const document = { createElement: () => ({}), head: { append(tag) { loads.push(tag); } } };
  runInNewContext(collectorSource, { window, document, URL, location: new URL(site + '/fw-analytics-collector.html') });
  assert.equal(loads.length, 0);
  assert.deepEqual(calls, [['firewatch:collector-ready', site]]);
  const message = (origin, source, path) => onMessage({ origin, source, data: {type: 'firewatch:page-view', path, referrer: 'https://example.test/a?token=x'} });
  message('https://other.invalid', parent, '/');
  message(site, {}, '/');
  message(site, parent, '/?view=map&person=private');
  assert.equal(loads.length, 0);
  message(site, parent, '/');
  message(site, parent, '/?view=map');
  assert.equal(loads.length, 1);
  assert.match(loads[0].src, /gtag\/js\?id=G-RXWP1K2FN3$/);
  const config = window.dataLayer.find(e => e[0] === 'config')[2];
  assert.equal(config.send_page_view, false);
  assert.equal(config.allow_google_signals, false);
  assert.equal(config.allow_ad_personalization_signals, false);
  const events = Array.from(window.dataLayer).filter(e => e[0] === 'event');
  assert.equal(events.length, 2);
  assert.equal(events[1][2].page_location, site + '/?view=map');
  assert.equal(events[1][2].page_referrer, 'https://example.test/');
});

test('cookie policy is static and can reopen existing preferences',()=>{
  const existing=fixture(JSON.stringify({ value:'accept',until:Date.now()+50000 }),'?privacy=1');
  assert.equal(existing.panel.open,true);
  const html=readFileSync(new URL('../public/cookies.html',import.meta.url),'utf8');
  assert.match(html,/FWSESS/);
  assert.match(html,/90 dní/);
  assert.match(html,/href="\/\?privacy=1"/);
  assert.doesNotMatch(html,/<script\b/i);
});
