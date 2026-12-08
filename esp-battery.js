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
  if (last.pct<=reserve) return {state:'low', observed_at};
  // This firmware does not report USB state. A plateau at full voltage or an
  // increase is not evidence of discharge: reset the usable trend after either.
  if (last.pct>=95) return {state:'not_discharging', observed_at};
  const run = [last];
  for (let i=samples.length-2; i>=0; i--) {
    const current=samples[i], next=samples[i+1];
    if (next.time-current.time>15*minute || next.mv-current.mv>=45 || current.pct>=95) break;
    run.unshift(current);
  }
  if (run.length<13 || last.time-run[0].time<60*minute) return {state:'learning', observed_at};
  const group = Math.floor(run.length/3);
  const summarize = items=>({
    time:median(items.map(x=>x.time)), mv:median(items.map(x=>x.mv)), pct:median(items.map(x=>x.pct))
  });
  const a=summarize(run.slice(0,group)), b=summarize(run.slice(group,-group)), c=summarize(run.slice(-group));
  if (a.mv-c.mv<75 || a.pct-b.pct<3 || b.pct-c.pct<3) return {state:'not_discharging', observed_at};
  const rates=[(a.pct-b.pct)*minute/(b.time-a.time),(b.pct-c.pct)*minute/(c.time-b.time)];
  const min=Math.min(...rates), max=Math.max(...rates);
  if (min<=0 || max/min>3) return {state:'learning', observed_at};
  const left=last.pct-reserve;
  const min_minutes=Math.max(0,Math.floor(left/(max*1.25)/15)*15);
  const max_minutes=Math.ceil(left/(min*0.8)/15)*15;
  if (max_minutes>24*60 || max_minutes<=min_minutes) return {state:'learning', observed_at};
  return {state:'estimate', observed_at, min_minutes, max_minutes};
}
