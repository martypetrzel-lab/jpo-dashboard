(() => {
  'use strict';
  const site = 'https://firewatchcz.cz';
  if (location.origin !== site || location.pathname !== '/') return;
  const key = 'firewatch:analytics-choice:v1';
  const duration = 180 * 24 * 60 * 60 * 1000;
  const views = new Set(['overview', 'events', 'map', 'analytics', 'regions', 'reports', 'dispatchStories', 'supporters']);
  let frame = null, ready = false, previous = '', first = true;
  let choice = readChoice();
  const consent = (value) => value === 'accept' || value === 'reject';
  const readReferrer = () => {
    try {
      const value = new URL(document.referrer);
      return ['https:', 'http:'].includes(value.protocol) && value.origin !== site ? value.origin + '/' : '';
    } catch { return ''; }
  };
  function readChoice() {
    try {
      const saved = JSON.parse(localStorage.getItem(key));
      return saved?.until > Date.now() && ['accept', 'reject'].includes(saved.value) ? saved.value : null;
    } catch { return null; }
  }
  function page() {
    const name = new URL(location.href).searchParams.get('view') ?? 'overview';
    return views.has(name) ? (name === 'overview' ? '/' : '/?view=' + name) : null;
  }
  function stop() {
    frame?.remove();
    frame = null;
    ready = false;
    previous = '';
  }
  function track() {
    if (choice !== 'accept') return;
    const path = page();
    if (!path) { stop(); first = false; return; }
    if (!frame) {
      frame = document.createElement('iframe');
      frame.hidden = true;
      frame.tabIndex = -1;
      frame.title = 'Měření návštěvnosti';
      frame.setAttribute('aria-hidden', 'true');
      frame.setAttribute('sandbox', 'allow-scripts allow-same-origin');
      frame.referrerPolicy = 'no-referrer';
      frame.src = '/fw-analytics-collector.html';
      document.body.append(frame);
    }
    if (!ready || previous === path) return;
    frame.contentWindow.postMessage({
      type: 'firewatch:page-view', path, referrer: previous ? site + previous : first ? readReferrer() : '',
    }, site);
    previous = path;
    first = false;
  }
  window.addEventListener('message', (event) => {
    if (event.origin !== site || !frame || event.source !== frame.contentWindow || event.data !== 'firewatch:collector-ready') return;
    ready = true;
    track();
  });
  function expireCookies() {
    for (const piece of document.cookie.split(';')) {
      const name = piece.split('=')[0].trim();
      if (!/^_ga(?:_[A-Z0-9]+)?$/.test(name)) continue;
      const expiry = name + '=; Max-Age=0; Path=/; SameSite=Lax; Secure';
      document.cookie = expiry;
      document.cookie = expiry + '; Domain=firewatchcz.cz';
    }
  }
  function choose(value) {
    choice = value;
    try { localStorage.setItem(key, JSON.stringify({ value, until: Date.now() + duration })); } catch {}
    if (value === 'accept') track();
    else { stop(); expireCookies(); }
  }
  function el(tag, label) {
    const node = document.createElement(tag);
    if (label) node.textContent = label;
    return node;
  }
  const box = el('aside');
  box.id = 'fw-visit-analytics';
  box.setAttribute('aria-label', 'Soukromí a měření návštěvnosti');
  const panel = el('section');
  panel.id = 'fw-visit-analytics-panel';
  panel.hidden = consent(choice);
  const settings = el('button', 'Nastavení soukromí');
  settings.type = 'button';
  settings.setAttribute('aria-controls', panel.id);
  settings.setAttribute('aria-expanded', String(!panel.hidden));
  const help = el('a', 'Jak Google zpracovává data');
  help.href = 'https://policies.google.com/technologies/partner-sites?hl=cs';
  help.target = '_blank';
  help.rel = 'noopener noreferrer';
  const actions = el('div');
  actions.className = 'fw-analytics-actions';
  const reject = el('button', 'Odmítnout');
  const accept = el('button', 'Povolit analytiku');
  for (const [button, value] of [[reject, 'reject'], [accept, 'accept']]) {
    button.type = 'button';
    button.addEventListener('click', () => {
      choose(value);
      panel.hidden = true;
      settings.setAttribute('aria-expanded', 'false');
      settings.focus();
    });
  }
  settings.addEventListener('click', () => {
    panel.hidden = !panel.hidden;
    settings.setAttribute('aria-expanded', String(!panel.hidden));
    if (!panel.hidden) reject.focus();
  });
  actions.append(reject, accept);
  panel.append(el('h2', 'Měření návštěvnosti'), el('p', 'Pokud souhlasíš, Google Analytics nám pomůže zjistit, odkud lidé přicházejí a jaké veřejné stránky používají. Odmítnutí fungování webu nezmění. Volbu můžeš kdykoli upravit.'), help, actions);
  box.append(panel, settings);
  document.body.append(box);
  window.addEventListener('storage', (event) => {
    if (event.key && event.key !== key) return;
    choice = readChoice();
    if (choice === 'accept') track();
    else { stop(); expireCookies(); }
    panel.hidden = consent(choice);
    settings.setAttribute('aria-expanded', String(!panel.hidden));
  });
  window.addEventListener('popstate', track);
  new MutationObserver(track).observe(document.body, { attributes: true, attributeFilter: ['data-workspace'] });
  track();
})();
