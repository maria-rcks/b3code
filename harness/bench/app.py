#!/usr/bin/env python3
"""harness/bench/app.py RESULTS.json: the native window against T3 Code's web app in Chrome.

Writes docs/app-dark.svg and docs/app-light.svg (races.py), the table in docs/app.md and the README's sentences.
RESULTS.json: {"tests": [{"name", "short", "unit", "b3 code": [runs], "T3 Code": [runs]}, ...]}; `short` is the name in the
picture, or null for a test that is only in the table. Less is better in all of them."""
import html
import json
import os
import re
import statistics as st
import sys

import races

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
US, THEM = 'b3 code', 'T3 Code'
tests = json.load(open(sys.argv[1]))['tests']
num = lambda v: f'{v:,.0f}' if v >= 100 else f'{v:.1f}'
rows, count = [], {'ahead': 0, 'tied': 0, 'behind': 0}
for t in tests:
    a, b = t[US], t[THEM]
    us, them = st.median(a), st.median(b)
    verdict = 'tied' if min(a) <= max(b) and min(b) <= max(a) else 'ahead' if us < them else 'behind'
    count[verdict] += 1
    x = max(us / them, them / us)
    words = 'tied' if verdict == 'tied' else f'{x:.1f}x {"better" if us < them else "worse"}'
    rows.append(f"| {t['name']} | {num(us)} {t['unit']} | {num(them)} {t['unit']} | {words} |")
line = f"Ahead in {count['ahead']} of {len(tests)} tests" + ''.join(f", {k} in {count[k]}" for k in ('tied', 'behind') if count[k]) + '.'


def put(path, name, text):
    s = open(path).read()
    s, n = re.subn(rf'(<!-- {name} -->\n).*?(<!-- /{name} -->)', lambda g: g[1] + text + g[2], s, flags=re.S)
    assert n == 1, (path, name)
    open(path, 'w').write(s)


shown = [(t['short'], t['unit'], {US: st.median(t[US]), THEM: st.median(t[THEM])}) for t in tests if t['short']]
for mode, svg in races.races(US, shown).items(): open(f'{ROOT}/docs/app-{mode}.svg', 'w').write(svg)
put(ROOT + '/docs/app.md', 'numbers', f'{line}\n\n| | {US} | {THEM} | |\n|---|--:|--:|---|\n' + '\n'.join(rows) + '\n')
put(ROOT + '/README.md', 'app', f"""<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/app-dark.svg">
  <img src="docs/app-light.svg" alt="{html.escape(races.words(shown))}" width="760">
</picture>

{line} """)
print(line, *rows, sep='\n')
