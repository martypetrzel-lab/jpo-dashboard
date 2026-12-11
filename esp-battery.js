const minute = 60_000;
// Forecast a conservative reserve (5% on the firmware's approximate voltage curve),
// not the actual cell protection / device cut-off point.
const reserve = 5;

function median(values) {
  const sorted = [...values].sort((a,b) => a-b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid-1]+sorted[mid])/2;
}

export function estimateEspBattery(rows, {now=Date.now(), online=false}={}) {
  const samples = rows.map(r => ({
    time: new Date(r.observed_at).getTime(), mv: r.battery_mv, pct: r.battery_percent
  })).filter(p => Number.isInteger(p.mv) && p.mv >= 3000 && p.mv <= 4350
    && Number.isInteger(p.pct) && p.pct >= 0 && p.pct <= 100
    && Number.isFinite(p.time) && p.time <= now && p.time >= now - 240*minute)
    .sort((a,b)=>a.time-b.time);
  const last = samples.at(-1);
  if (!last) return {state:'no_samples'};
  const observed_at = new Date(last.time).toISOString();
  if (!online || now-last.time>10*minute) return {state:'stale', observed_at};
  const summarize = items=>({
    time:median(items.map(x=>x.time)), mv:median(items.map(x=>x.mv)), pct:median(items.map(x=>x.pct))
  });
  const thirds = points => {
    const group = Math.floor(points.length/3);
    return [summarize(points.slice(0,group)), summarize(points.slice(group,-group)), summarize(points.slice(-group))];
  };
  // The Heltec supplies voltage, not USB/charger state. A sustained rise is
  // consistent with charging; a single jump or a flat battery is not proof.
  let lastRise = -1;
  for (let i=6;i<samples.length;i++) {
    const window=samples.slice(i-6,i+1);
    const span=window.at(-1).time-window[0].time;
    if(span<25*minute || span>75*minute || window.some((p,j)=>j>0 &&
      (p.time-window[j-1].time>15*minute || Math.abs(p.mv-window[j-1].mv)>=45))) continue;
    const [a,b,c]=thirds(window);
    if(b.mv-a.mv>=5 && c.mv-b.mv>=5 && c.mv-a.mv>=20 && window.at(-1).mv>=c.mv) {
      lastRise=i;
      if(i===samples.length-1) return {state:'voltage_rising',observed_at,
        rise_mv:Math.round(c.mv-a.mv),trend_minutes:Math.round((c.time-a.time)/minute)};
    }
  }
  if (last.pct<=reserve) return {state:'low', observed_at};
  // Keep the new discharge segment separate from the previous charge/discharge.
  const continuous = [last];
  for (let i=samples.length-2; i>=Math.max(0,lastRise); i--) {
    const current=samples[i], next=samples[i+1];
    if (next.time-current.time>15*minute || next.mv-current.mv>=45) break;
    continuous.unshift(current);
  }
  const detectDrop = points => {
    if (points.length < 7 || last.time-points[0].time < 25*minute) return null;
    const [a,b,c] = thirds(points);
    if (a.mv-b.mv < 5 || b.mv-c.mv < 5 || a.mv-c.mv < 20) return null;
    return {drop_mv: Math.round(a.mv-c.mv), trend_minutes: Math.round((c.time-a.time)/minute)};
  };
  const lastHalfHour = continuous.filter(p => p.time >= last.time-35*minute);
  // A shorter window can reveal discharge hidden by an earlier plateau.
  // Require an ongoing drop, not an old drop followed by another plateau or rise.
  const recentDrop = detectDrop(lastHalfHour);
  const recentFalling = recentDrop && last.mv <= summarize(lastHalfHour.slice(-3)).mv + 8;
  const trend = detectDrop(continuous) || (recentFalling ? recentDrop : null);
  const unresolved = state => trend
    ? {state:'discharging', observed_at, ...trend} : {state, observed_at};

  if (last.pct>=95) return unresolved('not_discharging');
  const first = continuous.findLastIndex(p => p.pct>=95) + 1;
  const run = continuous.slice(first);
  const forecast = points => {
    if (points.length<13 || last.time-points[0].time<60*minute) return 'learning';
    const [a,b,c] = thirds(points);
    if (a.mv-c.mv<75 || a.pct-b.pct<3 || b.pct-c.pct<3) return 'not_discharging';
    const rates=[(a.pct-b.pct)*minute/(b.time-a.time),(b.pct-c.pct)*minute/(c.time-b.time)];
    const min=Math.min(...rates), max=Math.max(...rates);
    if (min<=0 || max/min>3) return 'learning';
    const left=last.pct-reserve;
    const min_minutes=Math.max(0,Math.floor(left/(max*1.25)/15)*15);
    const max_minutes=Math.ceil(left/(min*0.8)/15)*15;
    if (max_minutes>24*60 || max_minutes<=min_minutes) return 'learning';
    return {state:'estimate', observed_at, min_minutes, max_minutes};
  };
  const base = forecast(run);
  if (typeof base !== 'string') return base;
  if (recentFalling) {
    for (let i=1; i<=run.length-13 && last.time-run[i].time>=60*minute; i++) {
      if (last.time-run[i].time>120*minute) continue;
      const recentEstimate=forecast(run.slice(i));
      if (typeof recentEstimate !== 'string') return recentEstimate;
    }
  }
  return unresolved(base);
}
