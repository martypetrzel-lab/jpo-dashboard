const districts = require('./area-catalog.json');
const key = (s) => String(s ?? '').normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().replace(/[^a-z0-9]+/g,'_').replace(/^_|_$/g,'');
const topic = (region, district) => 'fwcz_new_' + key(region) + (district ? '_' + key(district) : '');
const MAX_AGE = 20 * 60_000;
// Called with a known newly inserted record, not a row discovered in the archive.
function routeAlert(event, now = Date.now()) {
  const region = event?.source;
  if (!Object.hasOwn(districts,region) || event.is_jpo_event !== true || event.is_closed !== false) return [];
  if (event.normalized_status !== 'active' || event.source_record_unavailable === true || event.is_carryover_active === true) return [];
  const observed = new Date(event.first_seen_at).getTime();
  const eventTime = Date.parse(event.reported_at || event.start_time_iso || event.pub_date);
  if (![observed,eventTime].every(t => Number.isFinite(t) && now-t >= 0 && now-t <= MAX_AGE)) return [];
  if (!/^[\w.:-]{1,140}$/.test(event.id || '')) return [];
  const officialLine = region==='stredocesky' &&
    String(event.description_raw || '').match(/(?:^|<br\s*\/?>|[\r\n])\s*okres\s+([^<\r\n]+)/i)?.[1];
  const district = String(event.district_text || officialLine || '').trim().replace(/^okres\s+/i,'');
  const matched = district && districts[region].find(x => key(x) === key(district));
  return [topic(region), ...(matched ? [topic(region,matched)] : [])];
}
module.exports={ routeAlert };
