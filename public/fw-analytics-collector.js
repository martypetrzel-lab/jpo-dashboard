(() => {
  'use strict';
  const site = 'https://firewatchcz.cz';
  const id = 'G-RXWP1K2FN3';
  const routes = new Set(['/', '/?view=events', '/?view=map', '/?view=analytics', '/?view=regions', '/?view=reports', '/?view=dispatchStories', '/?view=supporters']);
  if (location.origin !== site || window.parent === window) return;
  let loaded = false;
  window.dataLayer = [];
  function gtag() { window.dataLayer.push(arguments); }
  window.gtag = gtag;
  function cleanReferrer(input) {
    if (typeof input !== 'string') return '';
    try {
      const url = new URL(input);
      if (url.origin === site) return routes.has(url.pathname + url.search) ? site + url.pathname + url.search : '';
      return ['http:', 'https:'].includes(url.protocol) ? url.origin + '/' : '';
    } catch { return ''; }
  }
  window.addEventListener('message', (event) => {
    if (event.origin !== site || event.source !== window.parent) return;
    const payload = event.data;
    if (payload?.type !== 'firewatch:page-view' || !routes.has(payload.path)) return;
    const page_location = site + payload.path;
    const page_referrer = cleanReferrer(payload.referrer);
    const page_title = 'FireWatch CZ';
    if (!loaded) {
      loaded = true;
      gtag('consent', 'default', { analytics_storage: 'granted', ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied' });
      gtag('js', new Date());
      gtag('config', id, {
        send_page_view: false, allow_google_signals: false, allow_ad_personalization_signals: false,
        cookie_domain: 'firewatchcz.cz', cookie_expires: 7776000, cookie_update: false,
        page_title, page_location, page_referrer,
      });
      const tag = document.createElement('script');
      tag.async = true;
      tag.referrerPolicy = 'no-referrer';
      tag.src = 'https://www.googletagmanager.com/gtag/js?id=' + id;
      document.head.append(tag);
    }
    gtag('event', 'page_view', { send_to: id, page_title, page_location, page_referrer });
  });
  window.parent.postMessage('firewatch:collector-ready', site);
})();
