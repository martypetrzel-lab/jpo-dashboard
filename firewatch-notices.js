// Reviewed, dated editorial notices. These are not dispatches or HZS feed items.
const officialHZS='https://x.com/hasici_cr/status/2131084439685865837';
const officialMV='https://x.com/vnitro/status/2131070952754594290';
const conference='https://ct24.ceskatelevize.cz/clanek/domaci/weby-resortu-vnitra-po-kyberutoku-stale-nefunguji-lide-si-nevyridi-prukazy-380392';
const notices=[{
  id:'kyberutok-vnitro-2026-12-11',
  sourceKind:'firewatch_notice',
  kind:'notice',
  source_label:'Redakce FireWatch CZ',
  source_published_at:'2026-12-11T11:44:00Z',
  tickerUntil:'2026-12-11T23:00:00Z',
  title:'Kyberútok na resort vnitra: weby měly výpadky, tísňové linky fungovaly',
  tickerText:'Kyberútok na resort vnitra: podle HZS nebyly linky 150 a 112 omezeny',
  summary:[
    'Ministerstvo vnitra 10. prosince oznámilo kybernetický útok a preventivně odpojilo část svých systémů. Mezi nedostupnými veřejnými weby byly i stránky policie a hasičů.',
    'HZS ČR uvedl, že incident neomezil linky 150 a 112. Podle mluvčí HZS zůstaly funkční i systémy operačního řízení.',
    'Na páteční tiskové konferenci vnitro oznámilo postupné obnovování služeb. Základní registry a Národní identitní autorita byly znovu spuštěny; ne všechny agendy byly obnovené.',
    'Při kontrole 11. prosince ve 12:31 měl FireWatch zpožděný příjem dat z Ústeckého kraje a Vysočiny. Příčinu zpoždění jednotlivých krajských přehledů nemáme potvrzenou. Zpoždění veřejných dat neznamená, že hasiči nevyjíždějí.',
  ].join('\n'),
  sources:[{label:'Ministerstvo vnitra: oznámení',url:officialMV},
    {label:'HZS ČR: stav tísňových linek',url:officialHZS},
    {label:'ČT24 / ČTK: páteční tisková konference',url:conference}],
},{
  id:'rescuenavigator-odstavka-2026-12-11',
  sourceKind:'firewatch_notice',
  kind:'notice',
  source_label:'Redakce FireWatch CZ',
  source_published_at:'2026-12-11T14:50:00Z',
  tickerUntil:'2026-12-12T23:00:00Z',
  title:'RescueNavigator je preventivně mimo provoz',
  tickerText:'RescueNavigator: preventivní odstávka, podle provozovatele aplikace nebyla napadena',
  summary:[
    'Provozovatel RescueNavigatoru aplikaci v souvislosti s incidentem v resortu vnitra preventivně odpojil kvůli bezpečnostním kontrolám. Podle jeho vyjádření samotná aplikace napadena nebyla.',
    'V době oznámení provozovatel přesný čas obnovení neuváděl. Aktualizaci o návratu přihlašování najdete ve Zprávách ze zásahů.',
  ].join('\n'),
  sources:[
    {label:'RescueNavigator: vyjádření provozovatele',url:'https://www.facebook.com/rescuenavigator/posts/pfbid02SRZoWLgQi749LDQYWQnGCZxqputvSAjYWrnozEdFEJ7sv8CkNRWJox3qs5nVUV9Hl'},
    {label:'Novinky: potvrzení preventivní odstávky',url:'https://www.novinky.cz/clanek/domaci-vnitro-podle-metnara-odhalilo-kyberutok-vcas-40613351'},
  ],
},{
  id:'rescuenavigator-prihlaseni-2026-12-13',
  sourceKind:'firewatch_notice',
  kind:'notice',
  source_label:'Redakce FireWatch CZ',
  source_published_at:'2026-12-13T09:27:00Z',
  tickerUntil:'2026-12-14T23:00:00Z',
  title:'RescueNavigator: přihlašování je podle provozovatele opět funkční',
  tickerText:'RescueNavigator: podle provozovatele je přihlašování opět funkční',
  summary:'Provozovatel RescueNavigatoru v aktualizaci pod oznámením o preventivní odstávce uvedl, že dokončil bezpečnostní kontroly a přihlašování do aplikace opět funguje. Jde o potvrzení přihlašování, nikoli o nezávislý test všech funkcí aplikace.',
  sources:[
    {label:'RescueNavigator pro JSDH: aktualizace v komentáři provozovatele pod oznámením',url:'https://www.facebook.com/rescuenavigator/posts/pfbid02SRZoWLgQi749LDQYWQnGCZxqputvSAjYWrnozEdFEJ7sv8CkNRWJox3qs5nVUV9Hl'},
  ],
},{
  id:'cernosice-co2-2026-12-14',
  sourceKind:'firewatch_notice',
  kind:'notice',
  source_label:'Redakce FireWatch CZ',
  source_published_at:'2026-12-14T13:26:00Z',
  tickerUntil:'2026-12-14T23:00:00Z',
  title:'Černošice: evakuace zimního stadionu kvůli zvýšené koncentraci CO₂',
  tickerText:'Černošice: kvůli zvýšené koncentraci CO₂ evakuovali hasiči ze zimního stadionu 52 lidí',
  summary:[
    'V pondělí 14. prosince dopoledne hasiči evakuovali ze zimního stadionu v Černošicích 44 dětí a osm dospělých. Mluvčí středočeských hasičů ČTK potvrdila, že naměřené hodnoty oxidu uhličitého překročily limit.',
    'Záchranáři ošetřili osm dětí s lehkou nevolností a převezli je do nemocnic k dovyšetření. Hasiči prostory odvětrávali a koncentraci dál měřili. Příčina zvýšené koncentrace zatím nebyla potvrzena.',
  ].join('\n'),
  sources:[
    {label:'Středočeský kraj: záznam zásahu',url:'https://pkr.kr-stredocesky.cz/pkr/zasahy-jpo/208954/'},
    {label:'ČTK: vyjádření hasičů a záchranářů',url:'https://www.ceskenoviny.cz/zpravy/vic-nez-50-lidi-bylo-kvuli-oxidu-uhlicitemu-evakuovano-ze-stadionu-v-cernosicich/2915361'},
    {label:'pozary.cz: průběh zásahu',url:'https://www.pozary.cz/clanek/311330-unik-oxidu-uhliciteho-na-zimnim-stadionu-v-cernosicich-si-vyzadal-evakuaci-desitek-deti/'},
  ],
}];

export function listFirewatchNotices(now=Date.now()) {
  return notices.filter(row=>Date.parse(row.source_published_at)<=now);
}
