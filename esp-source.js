// Central Bohemia has one automated authority after the ESP cutover.
export const centralFromEsp = (env = process.env) => String(env.STREDOCESKY_SOURCE || '').toLowerCase() === 'esp';

function invalid() { return Object.assign(new Error('invalid_esp_observation'), { status: 400 }); }
function timestamp(value, now) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(value)) throw invalid();
  const ms = Date.parse(value);
  if (!Number.isFinite(ms) || new Date(ms).toISOString().replace('.000Z', 'Z') !== value || ms < 1700000000000 || ms > now + 300000) throw invalid();
  return value;
}
export function parseEspBatch(body, now = Date.now()) {
  if (body?.source !== 'esp32_firewatch_v1' || !Array.isArray(body.items) || !body.items.length || body.items.length > 4) throw invalid();
  if (Buffer.byteLength(JSON.stringify(body)) > 48 * 1024) throw invalid();
  const ids = new Set();
  return body.items.map(item => {
    if (!item || typeof item.id !== 'string' || !/^RSS_FEED_\d{1,12}$/.test(item.id) || ids.has(item.id)
      || typeof item.title !== 'string' || !item.title.trim() || item.title.length > 2000
      || typeof item.descriptionRaw !== 'string' || item.descriptionRaw.length > 8192
      || typeof item.statusText !== 'string' || item.statusText.length > 200
      || typeof item.isClosed !== 'boolean' || typeof item.firstObservedOpen !== 'boolean') throw invalid();
    let url;
    try { url = new URL(item.link); } catch { throw invalid(); }
    const id = item.id.slice(9);
    const pathId = url.pathname.match(/^\/pkr\/zasahy-jpo\/(\d+)\/?$/)?.[1];
    const queryId = url.pathname === '/pkr/zasahy-jpo/' ? url.searchParams.get('id') : null;
    if (url.protocol !== 'https:' || url.hostname !== 'pkr.kr-stredocesky.cz' || url.port || url.username || url.password || (pathId || queryId) !== id) throw invalid();
    ids.add(item.id);
    const first = timestamp(item.firstObservedAt, now), observed = timestamp(item.observedAt, now);
    if (Date.parse(first) > Date.parse(observed)) throw invalid();
    if (item.firstEpoch != null && (!Number.isSafeInteger(item.firstEpoch) || item.firstEpoch * 1000 !== Date.parse(first))) throw invalid();
    const closed = item.closedObservedAt == null ? null : timestamp(item.closedObservedAt, now);
    if (closed && (Date.parse(closed) < Date.parse(first) || Date.parse(closed) > Date.parse(observed))) throw invalid();
    if (item.durationSeconds != null && (!Number.isSafeInteger(item.durationSeconds) || item.durationSeconds < 0
      || !item.firstObservedOpen || !closed || item.durationSeconds !== (Date.parse(closed) - Date.parse(first)) / 1000)) throw invalid();
    // Source content is whitelisted; device files, paths, keys and extra fields never reach DB.
    return { id: item.id, title: item.title, link: item.link, descriptionRaw: item.descriptionRaw,
      statusText: item.statusText, pubDate: typeof item.pubDate === 'string' ? item.pubDate.slice(0, 100) : null,
      isClosed: item.isClosed, firstObservedAt: first, observedAt: observed,
      firstObservedOpen: item.firstObservedOpen, closedObservedAt: closed,
      durationSeconds: item.durationSeconds ?? null };
  });
}
