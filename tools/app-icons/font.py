"""Writes two fonts to app/desktop/fonts. B3Icons.ttf has the Lucide icons of the window as letters, so an icon costs
as little as a letter. B3Digits.ttf is Inter with digits of one width in place of its own: the window's toolkit cannot
ask a font for them, and T3 Code shows times and counts with them.

    uv run --with fonttools --with picosvg tools/app-icons/font.py <T3 Code checkout>

Icon i of `Lucide` in app/look/icon_data.blood is the letter U+E000 + i with lines of 1.75, as T3 Code has them, and
U+E400 + i with lines of 2, as its menus have them, and U+E800 + i with lines of 4, for the smallest tick. A letter fills its em, which is Lucide's grid of 24.
"""
import json, pathlib, re, subprocess, sys
from fontTools.fontBuilder import FontBuilder
from fontTools.pens.cu2quPen import Cu2QuPen
from fontTools.pens.transformPen import TransformPen
from fontTools.pens.ttGlyphPen import TTGlyphPen
from fontTools.svgLib.path import parse_path
from picosvg.svg import SVG

here = pathlib.Path(__file__).parent
t3 = pathlib.Path(sys.argv[1])
names = json.loads(subprocess.run(["node", str(here / "gen.mjs"), str(t3), "--names"], capture_output=True, text=True, check=True).stdout)
icons = t3 / "apps/web/node_modules/lucide-react/dist/esm/icons"
EM = 1536


def nodes(file):
    text = (icons / f"{file}.js").read_text()
    alias = re.search(r"export \{ default \} from '\./(.*)\.js'", text)
    if alias:
        text = (icons / f"{alias[1]}.js").read_text()
    body = re.search(r"const __iconNode = (\[[\s\S]*?\n?\]);\nconst ", text)[1]
    return json.loads(subprocess.run(["node", "-e", f"process.stdout.write(JSON.stringify({body}))"], capture_output=True, text=True, check=True).stdout)


def outline(shapes, width, fill="none"):
    inner = "".join("<%s %s/>" % (tag, " ".join(f'{k}="{v}"' for k, v in p.items() if k != "key")) for tag, p in shapes)
    svg = SVG.fromstring(f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="{fill}" stroke="#000" stroke-width="{width}" stroke-linecap="round" stroke-linejoin="round">{inner}</svg>').topicosvg()
    pen = TTGlyphPen(None)
    k = EM / 24
    to = TransformPen(Cu2QuPen(pen, 0.5, reverse_direction=True), (k, 0, 0, -k, 0, EM))
    for shape in svg.shapes():
        parse_path(shape.as_path().d, to)
    return pen.glyph()


glyphs = {".notdef": TTGlyphPen(None).glyph()}
cmap = {}
for i, file in enumerate(names):
    file, _, full = file.partition("#")
    shapes = nodes(file)
    for start, width in ((0xE000, 1.75), (0xE400, 2)) + (((0xE800, 4),) if file == "check" else ()):
        name = f"u{start + i:X}"
        glyphs[name] = outline(shapes, width, "#000" if full else "none")
        cmap[start + i] = name
fb = FontBuilder(EM, isTTF=True)
fb.setupGlyphOrder(list(glyphs))
fb.setupCharacterMap(cmap)
fb.setupGlyf(glyphs)
fb.setupHorizontalMetrics({n: (EM, getattr(g, "xMin", 0) or 0) for n, g in glyphs.items()})
# The line is exactly the em, so a letter's box is the icon's.
fb.setupHorizontalHeader(ascent=EM, descent=0)
fb.setupNameTable({"familyName": "B3 Icons", "styleName": "Regular"})
fb.setupOS2(sTypoAscender=EM, sTypoDescender=0, usWinAscent=EM, usWinDescent=0, sCapHeight=EM)
fb.setupPost()
target = here / "../../app/desktop/fonts/B3Icons.ttf"
fb.save(target)
print(len(names), "icons,", target.stat().st_size, "bytes")

from fontTools import subset
from fontTools.ttLib import TTFont

font = TTFont(here / "../../app/desktop/fonts/Inter-Regular.ttf")
gsub = font["GSUB"].table
even = next(r.Feature for r in gsub.FeatureList.FeatureRecord if r.FeatureTag == "tnum")
same = {}
for i in even.LookupListIndex:
    for table in gsub.LookupList.Lookup[i].SubTable:
        same.update(getattr(table, "ExtSubTable", table).mapping)
for table in font["cmap"].tables:
    table.cmap = {c: same.get(g, g) if 48 <= c <= 57 else g for c, g in table.cmap.items()}
options = subset.Options(layout_features=["kern", "calt"], name_IDs=[0, 1, 2, 13, 14], hinting=False)
small = subset.Subsetter(options)
small.populate(unicodes=[*range(32, 127), 0xB7, 0x2026, 0x221E])
small.subset(font)
font["name"].setName("B3 Digits", 1, 3, 1, 0x409)
target = here / "../../app/desktop/fonts/B3Digits.ttf"
font.save(target)
print(target.stat().st_size, "bytes")
