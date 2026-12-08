import crypto from 'node:crypto';
import { parse as parseHtml } from 'node-html-parser';
import { XMLValidator } from 'fast-xml-parser';
import { parsePrahaAtomXml, isPrahaItemFresh, derivePrahaStatus, classifyPrahaEvent, extractPrahaLocation, normalizeAtomTimestamp } from './prague-atom.js';
import { parsePardubickyRss, parsePardubickyDetail, buildPardubickyEvent } from './pardubicky-rss.js';

export const regionalEspOnly = (env = process.env) => String(env.FIREWATCH_ESP_ONLY || '').toLowerCase() === '1';

function canonicalPraha(item) {
  try {
    const u = new URL(item.sourceUrl);
    return u.origin === 'https://bezpecnost.praha.eu' && /^\/udalosti\/[\w-]+\/?$/.test(u.pathname) && !u.username && !u.password;
  } catch { return false; }
}

function publicText(value, maxLength) {
  if (typeof value !== 'string') return '';
  const html = parseHtml(value.slice(0, 40_000));
  html.querySelectorAll('script,style,template,noscript,iframe').forEach(n=>n.remove());
  return html.structuredText.replace(/\s+/g,' ').trim().slice(0,maxLength);
}

// Public JSON used by the Prague municipal safety portal's own front page.
// A portal announcement is not a full HZS dispatch record. Keep the Atom UUID
// stable, and do not infer closure from the publication validity window.
export function parsePrahaPublicJson(raw) {
  let payload;
  try { payload=JSON.parse(raw); } catch { return null; }
  if (!Array.isArray(payload?.events) || !payload.events.length || payload.events.length>50) return null;
  const items=[];
  for(const entry of payload.events) {
    if (entry?.groupType!=='OSKS_ACTUALITY' || entry.publication?.private!==false ||
      entry.publication.publicationType!=='PUBLIC_PUBLISHED' ||
      !/^[0-9a-f]{32}$/i.test(entry.id || '') || typeof entry.relativeUrl!=='string' ||
      !/^[\w-]{1,140}$/.test(entry.relativeUrl)) continue;
    const hex=entry.id.toLowerCase();
    const externalId='urn:uuid:'+hex.replace(/^(........)(....)(....)(....)(............)$/,'$1-$2-$3-$4-$5');
    const title=publicText(entry.title,1000), description=publicText(entry.description,12000)||publicText(entry.perex,1500);
    const pubDate=normalizeAtomTimestamp(entry.validSince);
    const sourceUpdatedAt=normalizeAtomTimestamp(entry.publication.date);
    if(!title || !pubDate || !sourceUpdatedAt) continue;
    const sourceUrl='https://bezpecnost.praha.eu/udalosti/'+entry.relativeUrl;
    const stable={externalId,title,description,pubDate,sourceUpdatedAt,sourceUrl};
    items.push({id:'praha:'+externalId,source:'praha',...stable,link:sourceUrl,region:'Hlavní město Praha',
      ...derivePrahaStatus(title,description),...extractPrahaLocation(title,description),
      eventType:classifyPrahaEvent(title,description),
      isJpoEvent:/\b(?:hzs|hasič|hasiči|jednotka požární ochrany)\b/i.test(title+' '+description),
      contentHash:crypto.createHash('sha256').update(JSON.stringify(stable)).digest('hex'),
      rawPayload:stable});
  }
  return items.length?items:null;
}

export function parseEspRegionFeed(region, xml, now = new Date()) {
  if (typeof xml !== 'string') return null;
  if (region==='praha' && xml.trimStart().startsWith('{')) {
    const items=parsePrahaPublicJson(xml);
    return items ? items.filter(item=>isPrahaItemFresh(item,{now,maxAgeHours:24})
      && Date.parse(item.pubDate) <= now.getTime()) : null;
  }
  if (/<!\s*(DOCTYPE|ENTITY)\b/i.test(xml) || XMLValidator.validate(xml) !== true) return null;
  if (region === 'pardubicky') {
    const parsed = parsePardubickyRss(xml);
    if (!parsed.length) return null;
    return parsed.filter(item => new Date(item.reportedAt).getTime() <= now.getTime() + 300000)
      .map(item => buildPardubickyEvent(item, null, { observedAt: item.reportedAt }));
  }
  if (region === 'praha') {
    const parsed = parsePrahaAtomXml(xml);
    if (!parsed.length) return null;
    return parsed.filter(item => canonicalPraha(item) && isPrahaItemFresh(item,{now,maxAgeHours:24})
      && new Date(item.sourceUpdatedAt).getTime() <= now.getTime() + 300000);
  }
  return null;
}

export function buildEspPardubickyDetail(externalId, html, previous) {
  if (!/^\d{1,20}$/.test(externalId) || typeof html !== 'string' ||
      !new RegExp('<title>\\s*Detail události\\s+' + externalId + '\\s*<\\/title>', 'i').test(html)) return null;
  const detail = parsePardubickyDetail(html);
  if (!detail.city || !detail.type || (!detail.isClosed && !detail.isOpen)) return null;
  const reportedAt = previous.reported_at || previous.pub_date;
  if (!reportedAt || !Number.isFinite(new Date(reportedAt).getTime())) return null;
  return buildPardubickyEvent({
    externalId, sourceUrl:'https://www.hzspa.cz/vyjezdy/udalost.php?id='+externalId,
    reportedAt:new Date(reportedAt).toISOString(), cityText:previous.city_text,
    cityPart:previous.city_part || previous.raw_payload?.cityPart, description:previous.description_raw,
    typeHint:previous.raw_payload?.type
  }, detail);
}
