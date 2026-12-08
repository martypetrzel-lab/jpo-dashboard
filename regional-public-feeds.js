import proj4 from 'proj4';

const regional = {
  plzensky: ['Plzeňský kraj', 'https://zasahy.hzsplk.cz/', 43, 'closed'],
  vysocina: ['Kraj Vysočina', 'https://webohled.hasici-vysocina.cz/udalosti/', 108],
  ustecky: ['Ústecký kraj', 'https://udalosti.hzsulk.cz/', 60],
  jihomoravsky: ['Jihomoravský kraj', 'https://udalosti.firebrno.cz/', 116],
};
export const regionalDispatchSources = Object.freeze(Object.fromEntries(
  Object.entries(regional).map(([region, [label, sourceUrl, , coverage]]) => [region, Object.freeze({label, sourceUrl,...(coverage?{coverage}:{})})])
));
// Match the public UI's Otevřené/Uzavřené filter; 500 is not final closure in that grouping.
const active = new Set([210,400,410,420,430,440,500]);
const completed = new Set([510,520,600,610,620,700,710,750,760,780,800]);
const types = new Map([
  [3100,'Požár'],[3200,'Dopravní nehoda'],[3400,'Únik nebezpečných látek'],[3500,'Technická pomoc'],
  [3550,'Záchrana osob a zvířat'],[3600,'Formálně založená událost'],[3700,'Jiná událost'],
  [3800,'Planý poplach'],[3900,'Technologický test'],[5000,'Událost na objektu'],
]);
const prague = new Intl.DateTimeFormat('sv-SE', {
  timeZone:'Europe/Prague',year:'numeric',month:'2-digit',day:'2-digit',
  hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23',
});
function time(value, now) {
  const match=value.match(/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})?$/i);
  if (!match) return null;
  const [,wall,part='',zone]=match;
  const wallAsUtc=Date.parse(wall+part+'Z');
  if (!Number.isFinite(wallAsUtc) || new Date(wallAsUtc).toISOString().slice(0,19)!==wall) return null;
  if (zone) {
    const instant=Date.parse(value);
    return Number.isFinite(instant)?instant:null;
  }
  const candidates=[1,2].map(h=>wallAsUtc-h*3_600_000).filter(candidate=>
    prague.format(candidate).replace(' ','T')===wall && candidate<=now+300_000);
  // A repeated autumn hour is ambiguous; use the earlier valid instant.
  return candidates.length ? Math.min(...candidates) : null;
}
// The public Tmap frontend calls createPoint(-gis1, -gis2) in WKID 102067
// (EPSG:5514). Use the EPSG projection/operation rather than approximating town centers.
const sJtsk='+proj=krovak +lat_0=49.5 +lon_0=24.8333333333333 +alpha=30.2881397527778 +k=0.9999 +x_0=0 +y_0=0 +ellps=bessel +towgs84=589,76,480,0,0,0,0 +units=m +no_defs';
const toWgs84=proj4(sJtsk,'EPSG:4326');
function coordinates(gis1,gis2) {
  const values=[gis1,gis2];
  if (!values.every(x=>typeof x==='number'||(typeof x==='string'&&/^\d+(?:\.\d+)?$/.test(x)))) return {};
  const [x,y]=values.map(Number);
  if (!(x>=400000&&x<=950000&&y>=850000&&y<=1250000)) return {};
  try {
    const [lon,lat]=toWgs84.forward([-x,-y]);
    return lon>=12&&lon<=19&&lat>=48.5&&lat<=51.15 ? {lat,lon} : {};
  } catch { return {}; }
}
function safeText(value,maxLength) {
  return typeof value==='string' ? value.replace(/[\u0000-\u001f\u007f]+/g,' ').replace(/\s+/g,' ').trim().slice(0,maxLength) : '';
}

export function parseRegionalDispatchFeed(region,raw,now=new Date()) {
  if (!Object.hasOwn(regional,region) || typeof raw!=='string' || !Number.isFinite(+now)) return null;
  const nowMs=+now;
  const [,sourceUrl,regionId,coverage]=regional[region];
  let payload;
  try { payload=JSON.parse(raw); } catch { return null; }
  if (!Array.isArray(payload) || payload.length>2000) return null;
  const rows=new Map();
  let structurallyValid=0;
  for (const e of payload) {
    if (!e || !Number.isSafeInteger(e.id) || e.id<=0 || !Number.isInteger(e.kraj?.id) ||
        !Number.isInteger(e.stavId) || typeof e.casOhlaseni!=='string' || !Number.isInteger(e.typId)) continue;
    structurallyValid++;
    if (e.kraj.id!==regionId) continue;
    const instant=time(e.casOhlaseni,nowMs);
    if (instant==null || instant>nowMs+300_000 || instant<nowMs-48*3_600_000) continue;
    const externalId=String(e.id);
    const category=types.get(e.typId)||'Událost';
    const cityText=safeText(e.obec,150);
    const district=safeText(e.okres?.nazev,150);
    const summary=safeText(e.poznamkaProMedia,240);
    const status=active.has(e.stavId)?'active':completed.has(e.stavId)?'completed':'unknown';
    if (coverage==='closed'&&status!=='completed') continue;
    const statusText=status==='active'?'Probíhá zásah':status==='completed'?'Ukončeno':'Stav neuveden';
    const title=[category,cityText,summary].filter(Boolean).join(' – ').slice(0,400);
    rows.set(externalId,{externalId,title,sourceUrl,reportedAt:new Date(instant).toISOString(),status,statusText,
      ...(cityText?{cityText}:{}),...(district?{district}:{}),subtype:category,...coordinates(e.gis1,e.gis2)});
  }
  return payload.length&&!structurallyValid?null:[...rows.values()];
}
