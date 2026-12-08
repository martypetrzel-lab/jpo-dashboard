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

const uk='ustecky',jm='jihomoravsky';
const verifiedPlans=[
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
export function selectDispatchPlan(event){
  if(!event||event.is_jpo_event===false||event.event_type!=='fire'||event.source_kind==='manual'
    || (Array.isArray(event.responding_units)?event.responding_units.length>0:!!event.responding_units))return null;
  if(!Object.hasOwn(publicDispatchPlans,event.source))return null;
  const source=publicDispatchPlans[event.source], reference={title:source.title,url:source.url};
  const city=normalizeName(event.city_text || event.geo_municipality), district=normDistrict(event.district_text);
  const locality=normalizeName(event.city_part || event.geo_locality);
  // An absent or contradictory locality is never filled with the most convenient part of town.
  const row=verifiedPlans.find(([r,c,d,part])=>r===event.source&&normalizeName(c)===city&&normDistrict(d)===district
    && (!part || normalizeName(part)===locality));
  const when=event.reported_at || event.first_seen_at;
  const eventTime=when?Date.parse(when):NaN;
  if(!row||!Number.isFinite(eventTime)||dayFmt.format(new Date(eventTime))<source.published)return {kind:'reference',source:reference};
  const verified=event.verified_alarm_level;
  const hasGrade=Number.isInteger(verified)&&verified>=1&&verified<=4;
  const level=hasGrade?verified:1;
  const units=row[5][level-1];
  if(!units?.length)return {kind:'reference',source:reference};
  return {kind:hasGrade?'verified_alarm_grade':'baseline_only',grade:grades[level-1],place:row[3]||row[1],
    units,source:{title:source.title,url:source.url+'#page='+row[4],version:source.published}};
}
