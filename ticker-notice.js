const defaultNotice = {
  text: 'Některé krajské přehledy zásahů jsou nedostupné nebo neúplné. Středočeská data se opět načítají, Praha zveřejňuje jen vybraná hlášení.',
  until: '2026-12-22T08:30:00.000Z',
};
export const tickerSettingKey = 'important_ticker_manual_v1';
export const tickerMaxLength = 180;

export function parseTickerNotice(body, now = Date.now()) {
  if (body?.enabled === false) return { text: '', until: null };
  if (body?.enabled !== true || typeof body.text !== 'string'
      || body.text.length > tickerMaxLength || ![6, 12, 24, 48, 72].includes(body.hours)) return null;
  const text = body.text.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/gu, ' ').trim();
  return text ? { text, until: new Date(now + body.hours * 3600000).toISOString() } : null;
}

export function readTickerNotice(value, now = Date.now()) {
  let row = value === null ? defaultNotice : null;
  try { if (value !== null) row = JSON.parse(value); } catch {}
  if (!row || typeof row.text !== 'string' || row.text.length > tickerMaxLength) return { text: '', until: null, active: false };
  const time = typeof row.until === 'string' ? Date.parse(row.until) : NaN;
  return { text: row.text, until: Number.isFinite(time) ? row.until : null, active: Boolean(row.text) && time > now };
}
