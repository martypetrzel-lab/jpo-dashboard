"""Generate factual first-degree assignments from two public PDFs (pdftotext -layout).
See docs/dispatch-plans.md for sources and excluded ambiguous rows.
"""
import json
import re
import sys
import unicodedata
from collections import Counter, defaultdict
from pathlib import Path

root = Path(__file__).resolve().parents[1]
def norm(name):
    return ''.join(c for c in unicodedata.normalize('NFD', name.casefold())
                   if not unicodedata.combining(c)).strip()

def pardubicky(pages):
    official = {(norm(c), norm(d)): (c, d) for c, d, *tail in
                json.loads((root / 'data/cuzk-map-area-points.json').read_text())['pardubicky']
                if tail[-1] == 'municipality'}
    found = defaultdict(list)
    district = ''
    for page, block in enumerate(pages, 1):
        if 'První stupeň požárního poplachového plánu' not in block:
            continue
        lines = block.splitlines()
        for i, line in enumerate(lines):
            area = re.match(r'^Území odbor (.+)', line)
            if area:
                district = area[1].strip()
            fields = re.split(r'\b(\d{6})\s+-\s+', line)
            if len(fields) != 9:
                continue
            city = official.get((norm(fields[0]), norm(district)))
            if city is None:
                continue
            units = [' '.join(x.split()) for x in fields[2::2]]
            # Skip wrapped or duplicated rows rather than inventing the missing content.
            continuation = lines[i+1] if i+1 < len(lines) else ''
            if re.match(r'^\s{12,}\S', continuation) and not re.search(r'\d{6}\s+-', continuation):
                continue
            if len(set(fields[1::2])) != 4 or any(not x or x.endswith('-') for x in units):
                continue
            found[city].append([*city, '', page, [units]])
    # The printed municipality row has exactly three entries and no fourth unit.
    pardubice = ('Pardubice', 'Pardubice')
    assert re.search(r'^Pardubice\s+532010 - CHS Pardubice\s+532232 - Sezemice\s+532384 - Staré Hradiště\s*$', pages[7], re.MULTILINE)
    found[pardubice] = [[*pardubice, '', 8, [['CHS Pardubice','Sezemice','Staré Hradiště']]]]
    return [v[0] for _, v in sorted(found.items()) if len(v) == 1]

VYS_DISTRICTS = dict(zip(
    ['HAVLÍČKŮV BROD','JIHLAVA','PELHŘIMOV','TŘEBÍČ','Ź´DÁR NAD SÁZAVOU'],
    ['Havlíčkův Brod','Jihlava','Pelhřimov','Třebíč','Žďár nad Sázavou']))
VYS_LOCATION = re.compile(r'^\s*(\d{1,7})\s+(.+?)\s{2,}')
VYS_UNIT = re.compile(r'\s+(I{1,3}/[12]|IV|V|I{1,3})(?=\s+|$)')
VYS_GRADE = re.compile(r'\s{2,}(?:IV|III\s*[AB]|II\s*[AB]|I\s*[AB])\s{2,}1\.?\s{2,}')

def vysocina(pages):
    groups = defaultdict(list)
    city = part = district = ''
    for page, block in enumerate(pages, 1):
        lines = block.splitlines()
        if len(lines) < 6 or not lines[0].strip().startswith('Poplachový plán'):
            continue
        area = VYS_DISTRICTS[lines[1].strip()]
        if district != area:
            city = part = ''
        district = area
        for line in lines[5:]:
            tokens = list(re.finditer(r'(?<!\S)\d{1,7}(?=\s+\D)', line))
            if not tokens or tokens[0].start() > 165:
                if line.strip() and city:
                    groups[(city, district)].append((part, page, None))
                continue
            first = tokens[0]
            if first.start() <= 6:
                m = VYS_LOCATION.match(line)
                city = ' '.join(m[2].split()) if m else ''
                part = ''
                tokens = tokens[1:]
            if not city:
                continue
            if tokens and tokens[0].start() < 55:
                m = VYS_LOCATION.match(line[tokens[0].start():])
                part = ' '.join(m[2].split()) if m else ''
            grade = VYS_GRADE.search(line)
            units = []
            if grade:
                tail = line[grade.end():]
                start = 0
                for m in VYS_UNIT.finditer(tail):
                    units.append(' '.join(tail[start:m.start()].split()))
                    start = m.end()
                if tail[start:].strip() or not 1 <= len(units) <= 5 or any(not u for u in units):
                    units = []
            groups[(city, district)].append((part, page, tuple(dict.fromkeys(units)) or None))
    result = []
    for (city, district), records in sorted(groups.items()):
        # Generalize to a municipality only if every table row has the same list.
        # Otherwise a part can match only if every row in that part agrees.
        overall = {units for _, _, units in records}
        if len(overall) == 1 and None not in overall:
            part, page, units = records[0]
            result.append([city, district, '', page, [units]])
            continue
        parts = defaultdict(list)
        for part, page, units in records:
            parts[part].append((page, units))
        for part, values in sorted(parts.items()):
            if part and len({u for _, u in values}) == 1 and values[0][1] is not None:
                page, units = values[0]
                result.append([city, district, part, page, [units]])
    return result

def main():
    if len(sys.argv) != 3:
        raise SystemExit('usage: import-dispatch-plans.py pardubicky-layout.txt vysocina-layout.txt')
    data = {region: parser(Path(path).read_text().split('\f'))
            for region, parser, path in zip(('pardubicky','vysocina'), (pardubicky,vysocina), sys.argv[1:])}
    print({k: (len(v), len({(c,d) for c,d,*_ in v})) for k,v in data.items()})
    out = '{\n' + ',\n'.join(json.dumps(k) + ':[\n' + ',\n'.join(
        json.dumps(row, ensure_ascii=False, separators=(',',':')) for row in values) + '\n]'
        for k, values in data.items()) + '\n}\n'
    (root / 'data/dispatch-plans-first-degree.json').write_text(out)

if __name__ == '__main__':
    main()
