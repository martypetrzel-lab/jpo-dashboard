import test from 'node:test';
import assert from 'node:assert/strict';
import {plzenPublicLayerUrl, parsePlzenPublicKml} from '../plzen-public-fallback.js';
import {plzenMunicipalityAt} from '../plzen-municipality-grid.js';
const doc=rows=>`<kml xmlns="http://www.opengis.net/kml/2.2"><Document><Style><IconStyle/></Style>${rows}</Document></kml>`;
const point=(id,title='DOPRAVNÍ NEHODA - ÚKLID VOZOVKY',stamp='2026-12-21 09:48:50')=>`<Placemark><name>${title}</name><description><![CDATA[Čas vzniku: ${stamp}<br/><a href='https://portal.hzspk.cz/hzs-vyjezd?file=udalost&amp;id=${id}'>Informace</a>]]></description><TimeStamp><when>2026-12-21T09:48:50Z</when></TimeStamp><Point><coordinates>13.123456,49.765432,0</coordinates></Point></Placemark>`;
const now=Date.parse('2026-12-21T08:55:00Z');

test('only the explicitly named public KML layer can be read; exact route, no protected detail',()=>{
  const text=`{url : 'http://portal.hzspk.cz/hzs-vyjezd?file=kml&token=officialmapfixture12345&v=123',\n type : 'kml',\n title : 'Zásahy HZS (dnes)',}`;
  assert.equal(new URL(plzenPublicLayerUrl(text)).protocol,'https:');
  assert.throws(()=>plzenPublicLayerUrl(text.replace('file=kml','file=udalost')));
  assert.throws(()=>plzenPublicLayerUrl(text.replace('portal.hzspk.cz','example.com')));
  assert.throws(()=>plzenPublicLayerUrl(text+text));
});
test('public markers use the Prague wall clock, remove precision, and do not expose medical points',()=>{
  const rows=parsePlzenPublicKml(doc(point('455186032')+point('455186032')+point('455184032','ZÁCHRANA OSOB A ZVÍŘAT - AED')),now);
  assert.deepEqual(rows.map(({city,district,...row})=>row),[{id:'455186032',title:'Dopravní nehoda - úklid vozovky',type:'traffic',reportedAt:'2026-12-21T08:48:50.000Z',lat:49.76,lon:13.12},
    {id:'455184032',title:'Záchrana osob a zvířat - aed',type:'rescue',reportedAt:'2026-12-21T08:48:50.000Z',lat:null,lon:null}]);
  assert.throws(()=>parsePlzenPublicKml(doc(point('455186032','POŽÁR','2026-12-21 12:48:50')),now));
  assert.throws(()=>parsePlzenPublicKml('<!DOCTYPE kml SYSTEM "file:///test">'+doc(''),now));
  assert.throws(()=>parsePlzenPublicKml('<html>login</html>',now));
  assert.deepEqual(parsePlzenPublicKml(doc(''),now),[]);
});

test('municipality matching uses local RÚIAN geometry and leaves uncertain or external cells empty',()=>{
  assert.equal(plzenMunicipalityAt(49.747,13.377)?.city,'Plzeň');
  assert.equal(plzenMunicipalityAt(49.747,13.377)?.district,'Plzeň-město');
  assert.equal(plzenMunicipalityAt(49.396,13.295)?.city,'Klatovy');
  assert.equal(plzenMunicipalityAt(50.08,14.4),null);
  assert.equal(plzenMunicipalityAt(NaN,13),null);
  const marker=point('455186032').replace('13.123456,49.765432','13.377,49.747');
  const [row]=parsePlzenPublicKml(doc(marker),now);
  assert.equal(row.city,'Plzeň');
  assert.notEqual(row.lat,49.747);
});
