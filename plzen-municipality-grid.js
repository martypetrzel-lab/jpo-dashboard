import {readFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';

const grid=JSON.parse(gunzipSync(readFileSync(new URL('./data/plzen-ruian-grid.json.gz',import.meta.url))));
const districtNames=new Map([
  [3401,'Domažlice'],[3404,'Klatovy'],[3405,'Plzeň-město'],[3406,'Plzeň-jih'],
  [3407,'Plzeň-sever'],[3408,'Rokycany'],[3410,'Tachov']
]);

// A cell is retained only when it lies strictly inside one RÚIAN municipality.
export function plzenMunicipalityAt(lat,lon) {
  if(!Number.isFinite(lat)||!Number.isFinite(lon))return null;
  const col=Math.floor(lon*grid.q), spans=grid.rows[Math.floor(lat*grid.q)];
  if(!spans)return null;
  let lo=0,hi=spans.length/3-1;
  while(lo<=hi){
    const mid=(lo+hi)>>1,base=mid*3;
    if(col<spans[base])hi=mid-1;
    else if(col>spans[base+1])lo=mid+1;
    else{
      const data=grid.municipalities[spans[base+2]];
      return data?{city:data[1],district:districtNames.get(data[2])||null}:null;
    }
  }
  return null;
}
