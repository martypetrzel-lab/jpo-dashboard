"""Generate conservative Plzeň municipality grid using Python stdlib + libgeos_c.
Download SOURCE into input.geojson, run:
  python generate-plzen-ruian-grid.py input.geojson output.json YYYY-MM-DD
"""
import ctypes as C, ctypes.util, json, math, sys
from collections import defaultdict
SOURCE = "https://ags.cuzk.gov.cz/arcgis/rest/services/RUIAN/MapServer/12/query?where=nutslau%20LIKE%20%27CZ032%25%27&outFields=kod%2Cnazev%2Cokres&outSR=4326&datumTransformation=1623&f=geojson&geometryPrecision=6"
LIB = C.CDLL(ctypes.util.find_library("geos_c"))
P,D,I,B,S = C.c_void_p,C.c_double,C.c_int,C.c_ubyte,C.c_char_p
def bind(name, result, *args):
    f = getattr(LIB,name)
    f.argtypes=args
    f.restype=result
    return f
init = bind("initGEOS",None,P,P); init(None,None)
reader = bind("GEOSGeoJSONReader_create",P)()
read = bind("GEOSGeoJSONReader_readGeometry",P,P,S)
rect = bind("GEOSGeom_createRectangle",P,D,D,D,D)
destroy = bind("GEOSGeom_destroy",None,P)
prep = bind("GEOSPrepare",P,P)
unprep = bind("GEOSPreparedGeom_destroy",None,P)
proper = bind("GEOSPreparedContainsProperly",B,P,P) # exclude boundary contacts
intersects = bind("GEOSPreparedIntersects",B,P,P)
valid = bind("GEOSisValid",B,P)
makevalid = bind("GEOSMakeValid",P,P)
Q = 500 # cell size 1/500 degrees in WGS84 (~140 m E/W by 222 m N/S)
data=json.load(open(sys.argv[1]))
names=[]; claims={}; conflict=set()
def points(x):
    if isinstance(x[0],(int,float)): yield x
    else:
        for i in x: yield from points(i)
for f in sorted(data["features"],key=lambda a:a["properties"]["kod"]):
    properties=f["properties"]
    assert f["geometry"]["type"] in ["Polygon","MultiPolygon"]
    names.append([int(properties["kod"]),properties["nazev"],int(properties["okres"])])
    idx=len(names)-1
    geom=read(reader,json.dumps(f["geometry"]).encode())
    assert geom
    if not valid(geom):
        fixed=makevalid(geom)
        destroy(geom)
        geom=fixed
        assert geom and valid(geom)==1
    geom_prepared=prep(geom)
    xy=list(points(f["geometry"]["coordinates"])); xs,ys=zip(*xy)
    for y in range(math.floor(min(ys)*Q)-1,math.floor(max(ys)*Q)+1):
        for x in range(math.floor(min(xs)*Q)-1,math.floor(max(xs)*Q)+1):
            box=rect(x/Q,y/Q,(x+1)/Q,(y+1)/Q)
            exact=proper(geom_prepared,box); assert exact in [0,1]
            if exact or (cross:=intersects(geom_prepared,box)):
                assert exact or cross==1
                pos=(y,x)
                if pos in claims or not exact: conflict.add(pos)
                if exact and pos not in claims: claims[pos]=idx
            destroy(box)
    unprep(geom_prepared); destroy(geom)
rows=defaultdict(list)
for (y,x),idx in sorted(claims.items()):
    if (y,x) in conflict: continue
    spans=rows[y]
    if spans and spans[-2]+1==x and spans[-1]==idx: spans[-2]=x
    else: spans.extend([x,x,idx])
assert len(names)==501
assert len(set(a[0] for a in names))==501
meta={"source":SOURCE,"license":"https://creativecommons.org/licenses/by/4.0/","attribution":"ČÚZK, RÚIAN (CC BY 4.0); výřez, transformace do WGS84 a převod na konzervativní mřížku","date":sys.argv[3],"q":Q,"municipalities":names,"rows":dict(rows)}
json.dump(meta,open(sys.argv[2],"w"),ensure_ascii=False,separators=(",",":"))
print("features, wholly covered cells, excluded intersecting cells, rows, spans",len(names),len(claims.keys()-conflict),len(conflict),len(rows),sum(len(s)//3 for s in rows.values()))
