import { readFileSync } from 'node:fs';
import { normalizeName, normalizeDistrict } from './location.js';

export const publicDispatchPlans=Object.freeze({
  stredocesky:{title:'Středočeský kraj · nařízení 4/2015',url:'https://sbirkapp.gov.cz/detail/SPPJYM7C26Q4AVPS'},
  praha:{title:'Praha · nařízení 12/2011',url:'https://sbirkapp.gov.cz/detail/SPPTON5WEFEZFYRK'},
  pardubicky:{title:'Pardubický kraj · nařízení 3/2023 a seznam JPO',url:'https://sbirkapp.gov.cz/detail/SPPQ5Q5CHRRZKY4U'},
  plzensky:{title:'Plzeňský kraj · nařízení 1/2011',url:'https://sbirkapp.gov.cz/detail/SPPKCQFRFXOQIQPI'},
  vysocina:{title:'Kraj Vysočina · nařízení a přílohy',url:'https://sbirkapp.gov.cz/detail/SPPQ24UU5RVBSNGI'},
  jihocesky:{title:'Jihočeský kraj · poplachový plán a příloha',url:'https://www.kraj-jihocesky.cz/cs/dokument-detail/1954'},
  karlovarsky:{title:'Karlovarský kraj · základní nařízení a novely',url:'https://sbirkapp.gov.cz/vydavatel/siqbxt2?ordering=4a'},
  liberecky:{title:'Liberecký kraj · požární ochrana a nařízení',url:'https://www.kraj-lbc.cz/urad/odbory/odbor-kancelare-hejtmana/oddeleni/oddeleni-krizoveho-rizeni/pozarni-ochrana-narizeni-libereckeho-kraje'},
  kralovehradecky:{title:'Královéhradecký kraj · plán a novela',url:'https://sbirkapp.gov.cz/detail/SPPUYGZCCGPJYTOQ'},
  zlinsky:{title:'Zlínský kraj · plán a novely',url:'https://sbirkapp.gov.cz/vydavatel/scsbwku?hlavni_typ=pp'},
  olomoucky:{title:'Olomoucký kraj · požární poplachový plán',url:'https://sbirkapp.gov.cz/detail/SPPXVWQAGPCT6RN4'},
  moravskoslezsky:{title:'Moravskoslezský kraj · plán a novela',url:'https://sbirkapp.gov.cz/detail/SPP3M75XXMWX3MPC'},
  ustecky:{title:'Ústecký kraj · seznam jednotek k nařízení č. 2/2025',url:'https://www.kr-ustecky.cz/file/2370569',published:'2025-11-14'},
  jihomoravsky:{title:'HZS Jihomoravského kraje · předurčenost katastrů',url:'https://www.krizport.cz/system/files/files/download/2026-JHM_PPP_01b-Obce.pdf',published:'2026-04-14'}
});

const regionalTables=JSON.parse(readFileSync(new URL('./data/dispatch-plans-first-degree.json',import.meta.url),'utf8'));
const tableSources={
  pardubicky:{
    title:'Oficiální příloha pro Pardubický kraj · I. stupeň',
    url:'https://pardubice.eu/data/files/3d/2a4/f630dcf8449aaaf53123ec259eda0197d8b/narizeni-pk-3-2023-pozarni-poplachovy-plan.pdf',
    published:'2024-01-01'
  },
  vysocina:{
    title:'Příloha č. 1 k nařízení Kraje Vysočina č. 5/2019 · I. stupeň',
    url:'https://sbirkapp.gov.cz/detail/SPPQ24UU5RVBSNGI/text',
    published:'2020-01-15'
  }
};
const uk='ustecky',jm='jihomoravsky',stc='stredocesky';
const localSources={
  Osov:{title:'Požární řád obce Osov č. 4/2024 · čl. 8',url:'https://osov.cz/documents/upload/pozarni-rad-obce.pdf',published:'2025-01-03'},
  Nehvizdy:{title:'Požární řád městyse Nehvizdy č. 3/2024 · příloha 1',url:'https://sbirkapp.gov.cz/detail/SPPOBPJYLBYYODFG/prilohy/10302',published:'2024-03-29'}
};
const verifiedPlans=[
  [stc,'Osov','Beroun','',4,[['HS Hořovice','HS Dobříš','JSDH Osov','JSDH Hostomice']],localSources.Osov],
  [stc,'Nehvizdy','Praha-východ','',null,[
    ['JSDH Nehvizdy','HS Stará Boleslav','JSDH Nové Jirny','JSDH Čelákovice'],
    ['JSDH Jirny','JSDH Vyšehořovice','JSDH Šestajovice','JSDH Brandýs nad Labem','JSDH Tuklaty','HS Český Brod'],
    ['JSDH Úvaly','JSDH Zápy','JSDH Přerov nad Labem','HS Satalice','HS Říčany'],
    ['JSDH Stará Boleslav','JSDH Břežany II.','JSDH Rostoklaty','JSDH Škvorec','HS Milovice']
  ],localSources.Nehvizdy],
  // UK table is scoped to the named settlement, never generalized to the whole municipality.
  [uk,'Arnoltice','Děčín','Arnoltice',4,[
    ['CHS Děčín','Labská Stráň','Hřensko','HS Česká Kamenice'],
    ['Děčín – Staré Město','Děčín – Horní Žleb','Markvartice','Děčín – Boletice n. Labem','Česká Kamenice','Benešov nad Ploučnicí'],
    ['Horní Habartice','Jílové','Velké Březno','Povrly','HS Petrovice']
  ]],
  [uk,'Hoštka','Litoměřice','Hoštka',42,[
    ['HS Štětí','Hoštka – Malešov','Štětí','Vrbice u Polep'],
    ['HS Roudnice nad Labem','Polepy','Snědovice','HS Úštěk','Horní Počaply','CHS Litoměřice'],
    ['CHS Mělník','Liběšice','Roudnice nad Labem','Želízy','Mělník Vehlovice – Chloumek']
  ]],
  [uk,'Varnsdorf','Děčín','Varnsdorf',127,[
    ['HS Varnsdorf','Varnsdorf','Rumburk','Seifhennersdorf','Dolní Podluží'],
    ['Horní Podluží','Jiříkov','Krásná Lípa','HS Šluknov','Cvikov','Chřibská'],
    ['HS Česká Kamenice','Nový Bor','Kytlice','Šluknov','Velký Šenov']
  ]],
  [uk,'Rumburk','Děčín','Rumburk 1',102,[
    ['Rumburk','HS Šluknov','Jiříkov','HS Varnsdorf','Ebersbach-Neugersdorf – Neugersdorf'],
    ['Krásná Lípa','Dolní Podluží','Horní Podluží','Šluknov','Varnsdorf','Velký Šenov'],
    ['Cvikov','Chřibská','HS Česká Kamenice','Mikulášovice','Vilémov (DC)']
  ]],
  [jm,'Strážnice','Hodonín','',88,[
    ['Strážnice','HS Veselí nad Moravou','Petrov (HO)','Vnorovy'],
    ['Hroznová Lhota','Veselí nad Moravou','Bzenec','Lipov','Rohatec','CHS Hodonín'],
    ['Ratíškovice','Uherský Ostroh (ZLK)','Vracov','Kunovice (ZLK)','CHS Uherské Hradiště (ZLK)']
  ]],
  [jm,'Mikulov','Břeclav','',74,[
    ['HS Mikulov','Sedlec','Březí','Milovice'],
    ['Perná','Lednice','Drnholec','Valtice','HS Hrušovany nad Jevišovkou','CHS Břeclav'],
    ['HS Hustopeče','Rakvice','HS Pohořelice','Podivín','Poštorná']
  ]],
  [jm,'Adamov','Blansko','',1,[
    ['Adamov','CHS Blansko','Bílovice nad Svitavou','Vranov u Brna'],
    ['Jedovnice','Březina (Pozořice)','Brno – Soběšice','CHS Brno – Lidická','Babice nad Svitavou','Kanice'],
    ['CHS Brno – Lidická','Brno – Obřany','Lelekovice','Brno – Husovice','Olomučany']
  ]]
];

const dayFmt = new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Prague',year:'numeric',month:'2-digit',day:'2-digit'});
const normDistrict=x=>normalizeName(normalizeDistrict(x));
const grades=['I.','II.','III.','zvláštní'];
const isGrade=level=>Number.isInteger(level)&&level>=1&&level<=4;
const planIndex=new Map();
for(const [region,city,district,part,page,levels,document] of [
  ...verifiedPlans,
  ...Object.entries(regionalTables).flatMap(([region,rows])=>rows.map(row=>[region,...row]))
]){
  const key=[region,normalizeName(city),normDistrict(district)].join('|');
  const list=planIndex.get(key) || [];
  list.push({part,partKey:normalizeName(part),city,page,levels,document});
  planIndex.set(key,list);
}
export function selectDispatchPlan(event){
  if(!event||event.is_jpo_event===false||event.event_type!=='fire'||event.source_kind==='manual'
    || (Array.isArray(event.responding_units)?event.responding_units.length>0:!!event.responding_units))return null;
  if(!Object.hasOwn(publicDispatchPlans,event.source))return null;
  const referenceSource=publicDispatchPlans[event.source];
  const reference={kind:'reference',source:{title:referenceSource.title,url:referenceSource.url}};
  const city=normalizeName(event.city_text || event.geo_municipality), district=normDistrict(event.district_text);
  const locality=normalizeName(event.city_part || event.geo_locality);
  // A plan for a standard location cannot stand in for a known motorway/special-object assignment.
  const special=[event.title,event.subtype,event.geo_detail,event.place_text].some(value=>
    /\b(dalnice|dalnicni|tunel|zvlastni objekt|zeleznicni trat|letiste|d[ ]?\d{1,2})\b/.test(normalizeName(value)));
  if(special)return reference;
  const rows=planIndex.get([event.source,city,district].join('|')) || [];
  const exact=locality ? rows.filter(r=>r.partKey===locality) : [];
  const eligible=exact.length ? exact : rows.filter(r=>!r.partKey);
  const row=eligible.length===1 ? eligible[0] : null;
  const source=row?.document || tableSources[event.source] || referenceSource;
  const when=event.reported_at || event.start_time_iso || event.pub_date || event.first_seen_at;
  const eventTime=when?Date.parse(when):NaN;
  if(!row||!Number.isFinite(eventTime)||dayFmt.format(new Date(eventTime))<source.published)return reference;
  const grade=[event.editorial_alarm?.level,event.verified_alarm_level,event.alarm_level].find(isGrade);
  const level=grade ?? 1;
  const units=row.levels[level-1];
  if(!units?.length)return reference;
  return {kind:grade?'verified_alarm_grade':'baseline_only',grade:grades[level-1],place:row.part||row.city,
    units,source:{title:source.title,url:source.url+(row.page?'#page='+row.page:''),version:source.published}};
}
