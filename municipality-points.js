import {readFileSync} from 'node:fs';
import {normalizeName} from './location.js';

const points=JSON.parse(readFileSync(new URL('./data/cuzk-map-area-points.json',import.meta.url),'utf8'));
// Only a unique name within the source's coverage is usable. If supplied, the
// district must match too. Never search a user's street, name or address here.
export function referenceMunicipalityPoint(context) {
  const name=normalizeName(context.municipality);
  const district=normalizeName(context.district);
  const candidates=(points[context.source] || []).filter(([n,d])=>
    normalizeName(n)===name && (!district || normalizeName(d)===district));
  if(candidates.length!==1)return null;
  const [,,lat,lon,precision]=candidates[0];
  return {lat,lon,precision:precision || 'municipality'};
}
