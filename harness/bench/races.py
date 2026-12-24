"""Bars for a README: one small race for each test, with every program that ran it, the fastest first.

races(us, tests) gives the two pictures {'dark': svg, 'light': svg}. `tests` is a list of (title, unit, {name: value}).
Less is better. A program that is far behind all others gets a cut bar. Free to use: MIT, like the projects.
"""
from html import escape
RED = '#E51732'
MODES = {'dark': dict(ink='#f2f2f2', soft='#a3a3a3', other='#5a5a5a', back='#0d1117'), 'light': dict(ink='#111111', soft='#5c5c5c', other='#b4b4b4', back='#ffffff')}
FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif"
W, GAP, NAME, ROW = 760, 44, 82, 21

def number(v, unit):
    if unit in ('ms', 'µs', 'ns') and v >= 1000: v, unit = v / 1000, {'ms': 's', 'µs': 'ms', 'ns': 'µs'}[unit]
    return f'{v:.0f} {unit}' if v >= 9.95 else f'{v:.1f} {unit}'

def race(x, y, w, us, title, unit, runs, c):
    runs = sorted(runs.items(), key=lambda r: r[1]); values = [v for _, v in runs]
    top = values[-1]
    if len(values) > 2 and top > 3 * values[-2]: top = values[-2] * 1.25
    room = w - NAME - 62; o = [f'<text x="{x}" y="{y + 12}" font-size="15" font-weight="600" fill="{c["ink"]}">{escape(title)}</text>']
    for i, (name, v) in enumerate(runs):
        ty = y + 26 + i * ROW; mine = name == us; b = max(room * min(v / top, 1), 2); r = min(3, b / 2)
        o.append(f'<text x="{x}" y="{ty + 11}" font-size="13" fill="{c["ink"] if mine else c["soft"]}"{" font-weight=" + chr(34) + "600" + chr(34) if mine else ""}>{escape(name)}</text>')
        o.append(f'<path fill="{RED if mine else c["other"]}" d="M{x + NAME},{ty}h{b - r:.1f}a{r:.1f},{r:.1f} 0 0 1 {r:.1f},{r:.1f}v{14 - 2 * r:.1f}a{r:.1f},{r:.1f} 0 0 1 -{r:.1f},{r:.1f}h-{b - r:.1f}z"/>')
        if v > top: o.append(f'<path fill="{c["back"]}" d="M{x + NAME + room - 26:.1f},{ty - 1}h5l-5,16h-5z"/>')
        o.append(f'<text x="{x + NAME + b + 7:.1f}" y="{ty + 11}" font-size="13" fill="{c["ink"] if mine else c["soft"]}"{" font-weight=" + chr(34) + "600" + chr(34) if mine else ""}>{number(v, unit)}</text>')
    return o, 26 + len(runs) * ROW

def races(us, tests):
    out = {}
    for mode, c in MODES.items():
        o, y, w = [], 0, (W - GAP) / 2
        for i in range(0, len(tests), 2):
            tall = 0
            for j, t in enumerate(tests[i:i + 2]):
                part, h = race(j * (w + GAP), y, w, us, *t, c); o += part; tall = max(tall, h)
            y += tall + 26
        out[mode] = f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {y - 26}" font-family="{FONT}">' + ''.join(o) + '</svg>\n'
    return out

def words(tests):
    """The same in words, for people who can't see the picture."""
    return ' '.join(f'{t}: ' + ', '.join(f'{n} {number(v, u)}' for n, v in sorted(r.items(), key=lambda x: x[1])) + '.' for t, u, r in tests)
