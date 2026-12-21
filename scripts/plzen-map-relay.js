import {fetchPlzenPublicKml,parsePlzenPublicKml} from '../plzen-public-fallback.js';

const key=process.env.FIREWATCH_API_KEY;
const endpoint='https://firewatchcz.cz/api/ingest/fallback/plzensky';
const request=(options={})=>fetch(endpoint,{redirect:'error',signal:AbortSignal.timeout(15000),...options,
  headers:{'X-API-Key':key,...options.headers}});
async function main(){
  if(!key)throw new Error('missing_key');
  const status=await request();
  if(!status.ok)throw new Error('status_'+status.status);
  const state=await status.json();
  if(state.ok!==true||typeof state.enabled!=='boolean')throw new Error('invalid_status');
  if(!state.enabled){console.log('Plzeň fallback stopped; no map request made.');return;}
  const kml=await fetchPlzenPublicKml();
  const expected=parsePlzenPublicKml(kml).length;
  const response=await request({method:'POST',headers:{'Content-Type':'application/vnd.google-earth.kml+xml'},body:kml});
  if(!response.ok)throw new Error('relay_'+response.status);
  const data=await response.json();
  if(data.ok!==true||(!data.stopped&&data.accepted!==expected))throw new Error('invalid_receipt');
  console.log(data.stopped?'Plzeň fallback stopped.':`Plzeň KML: ${data.accepted} validated, ${data.inserted} new.`);
}
main().catch(error=>{
  const message=/^(missing_key|status_\d+|relay_\d+|invalid_status|invalid_receipt|invalid_kml(?:_rows|_type)?|public_layer_(?:not_found|invalid)|feed_too_large|(?:config|kml)_unavailable)$/.test(error?.message)?error.message:'network_unavailable';
  console.error('Plzeň relay:',message);process.exitCode=1;
});
