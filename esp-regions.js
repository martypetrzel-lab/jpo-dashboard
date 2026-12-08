import { XMLValidator } from 'fast-xml-parser';
import { parsePrahaAtomXml, isPrahaItemFresh } from './prague-atom.js';
import { parsePardubickyRss, parsePardubickyDetail, buildPardubickyEvent } from './pardubicky-rss.js';

export const regionalEspOnly = (env = process.env) => String(env.FIREWATCH_ESP_ONLY || '').toLowerCase() === '1';

function canonicalPraha(item) {
  try {
    const u = new URL(item.sourceUrl);
    return u.origin === 'https://bezpecnost.praha.eu' && /^\/udalosti\/[\w-]+\/?$/.test(u.pathname) && !u.username && !u.password;
  } catch { return false; }
}

export function parseEspRegionFeed(region, xml, now = new Date()) {
  if (typeof xml !== 'string' || /<!\s*(DOCTYPE|ENTITY)\b/i.test(xml) || XMLValidator.validate(xml) !== true) return null;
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
