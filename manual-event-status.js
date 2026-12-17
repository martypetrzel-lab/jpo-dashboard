export function resolveManualEventStatus(body = {}, parseIso) {
  const mode = String(body.statusMode || 'unknown').toLowerCase();
  if (!['unknown', 'open', 'closed'].includes(mode)) return {error:'invalid_manual_status'};
  const startInput = body.startTimeIso || body.pubDate;
  const startTimeIso = parseIso(startInput) || (mode === 'open' && !startInput ? new Date().toISOString() : null);
  if (!startTimeIso) return {error:'manual_start_time_required'};
  const isClosed = mode === 'closed';
  const endTimeIso = isClosed ? parseIso(body.endTimeIso) : null;
  if (isClosed && body.endTimeIso && (!endTimeIso || Date.parse(endTimeIso) < Date.parse(startTimeIso))) {
    return {error:'invalid_manual_end_time'};
  }
  return {
    isClosed, startTimeIso, endTimeIso,
    statusText: {unknown:'stav nepotvrzen',open:'probíhá zásah',closed:'ukončená'}[mode],
    normalizedStatus: {unknown:'unknown',open:'active',closed:'completed'}[mode],
    statusSource: mode === 'unknown' ? 'manual_unconfirmed' : 'manual'
  };
}
