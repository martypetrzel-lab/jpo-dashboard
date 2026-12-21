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
  const panel = el('dialog');
  panel.id = 'fw-visit-analytics-panel';
  panel.hidden = true;
  panel.setAttribute('aria-labelledby', 'fw-analytics-heading');
  panel.setAttribute('aria-describedby', 'fw-analytics-intro');
  const settings = el('button', 'Nastavení soukromí');
  settings.type = 'button';
  settings.setAttribute('aria-haspopup', 'dialog');
  settings.setAttribute('aria-controls', panel.id);
  settings.setAttribute('aria-expanded', 'false');
  const help = el('a', 'Jak Google zpracovává data');
  help.href = 'https://policies.google.com/technologies/partner-sites?hl=cs';
  help.target = '_blank';
  help.rel = 'noopener noreferrer';
  const policy = el('a', 'Přehled cookies FireWatch');
  policy.href = '/cookies.html';
  policy.target = '_blank';
  policy.rel = 'noopener noreferrer';
  const links = el('div');
  links.className = 'fw-analytics-links';
  links.append(policy, help);
  const actions = el('div');
  actions.className = 'fw-analytics-actions';
  const reject = el('button', 'Pouze nezbytné');
  const accept = el('button', 'Povolit analytiku');
  function openPanel() {
    if (!panel.hidden) return;
    panel.hidden = false;
    settings.setAttribute('aria-expanded', 'true');
    if (typeof panel.showModal === 'function') panel.showModal();
    else panel.setAttribute('open', '');
    reject.focus();
  }
  function closePanel(restoreFocus=true) {
    if (panel.hidden) return;
    if (typeof panel.close === 'function') panel.close();
    else panel.removeAttribute('open');
    panel.hidden = true;
    settings.setAttribute('aria-expanded', 'false');
    if (restoreFocus) settings.focus();
  }
  for (const [button, value] of [[reject, 'reject'], [accept, 'accept']]) {
    button.type = 'button';
    button.addEventListener('click', () => { choose(value); closePanel(); });
  }
  // Escape always allows entry without enabling optional analytics.
  panel.addEventListener('cancel', (event) => {
    event.preventDefault();
    if (!consent(choice)) choose('reject');
    closePanel();
  });
  settings.addEventListener('click', openPanel);
  actions.append(reject, accept);
  const title = el('h2', 'Nastavení soukromí');
  title.id = 'fw-analytics-heading';
  const intro = el('p', 'Volitelná služba Google Analytics nám pomáhá zjistit, odkud návštěvníci přicházejí a jaké veřejné stránky používají. FireWatch funguje i bez ní. Volbu si pamatujeme 180 dní; kdykoli ji můžeš změnit v Nastavení soukromí.');
  intro.id = 'fw-analytics-intro';
  panel.append(title, intro, links, actions);
  box.append(panel, settings);
  document.body.append(box);
  if (!consent(choice) || new URL(location.href).searchParams.get('privacy') === '1') openPanel();
  window.addEventListener('storage', (event) => {
    if (event.key && event.key !== key) return;
    choice = readChoice();
    if (choice === 'accept') track();
    else { stop(); expireCookies(); }
    if (consent(choice)) closePanel(false);
    else openPanel();
  });
  window.addEventListener('popstate', track);
  new MutationObserver(track).observe(document.body, { attributes: true, attributeFilter: ['data-workspace'] });
  track();
})();
