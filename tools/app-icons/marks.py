"""Writes app/look/mark_data.blood: the providers' marks as T3 Code draws them, and the letters of project badges.

    uv run --with fonttools --with pillow tools/app-icons/marks.py <T3 Code checkout> <LiberationMono-Bold.ttf>
"""
import base64, io, json, pathlib, re, subprocess, sys
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.ttLib import TTFont
from PIL import Image

t3, font_file = pathlib.Path(sys.argv[1]), sys.argv[2]
icons = (t3 / "apps/web/src/components/Icons.tsx").read_text()


def from_icons(name):
    body = re.search(r"export const %s: Icon = .*?\n\);" % name, icons, re.S).group(0)
    box = re.search(r'viewBox="([^"]+)"', body).group(1)
    rule = ' fill-rule="evenodd"' if "evenodd" in body else ""
    return box, "".join(f'<path{rule} d="{d}"/>' for d in re.findall(r'\sd="([^"]+)"', body))


def from_package(name):
    """The icon of packages/provider-*/src/client.ts, whose constants need no import."""
    text = (t3 / f"packages/provider-{name}/src/client.ts").read_text()
    start = text.index("icon: {") + 6
    depth = 0
    for end in range(start, len(text)):
        depth += {"{": 1, "}": -1}.get(text[end], 0)
        if depth == 0:
            break
    before = re.sub(r"^import .*?;$", "", text[: text.index("export const")], flags=re.M | re.S)
    script = f"{before}process.stdout.write(JSON.stringify({text[start:end + 1]}))"
    icon = json.loads(subprocess.run(["node", "--input-type=module-typescript", "-e", script], capture_output=True, text=True, check=True).stdout)
    out = {}
    for theme in ("light", "dark"):
        defs = paths = ""
        for i, p in enumerate(icon["paths"]):
            fill = p["fill"][theme] if p.get("fill") else ""
            if p.get("gradient"):
                g = p["gradient"]
                stops = "".join(f'<stop offset="{s["offset"]}" stop-color="{s["color"]}"/>' for s in g["stops"])
                defs += f'<linearGradient id="g{i}" gradientUnits="userSpaceOnUse" x1="{g["x1"]}" y1="{g["y1"]}" x2="{g["x2"]}" y2="{g["y2"]}">{stops}</linearGradient>'
                fill = f"url(#g{i})"
            rule = ' fill-rule="evenodd"' if p.get("fillRule") == "evenodd" else ""
            paths += f'<path{rule}{f" fill={chr(34)}{fill}{chr(34)}" if fill else ""} d="{p["d"]}"/>'
        out[theme] = (icon["viewBox"], (f"<defs>{defs}</defs>" if defs else "") + paths, icon["fill"][theme])
    return out


def both(box, inner, light, dark):
    return {"light": (box, inner, light), "dark": (box, inner, dark)}


marks = {
    "codex": both(*from_icons("OpenAI"), "#000000", "#ffffff"),
    "claudeAgent": both(*from_icons("ClaudeAI"), "#d97757", "#d97757"),
    "cursor": from_package("cursor"), "fx": from_package("fx"), "opencode": from_package("opencode"),
    "kiro": from_package("kiro"), "muse": from_package("muse"), "pi": from_package("pi"),
}
registry = from_package("acp-registry")


def svg(m):
    box, inner, fill = m
    return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="{box}" fill="{fill}">{inner}</svg>'


def literal(text):
    return '"' + text.replace("\\", "\\\\").replace('"', '\\"').replace("$", "\\$") + '"'


def arm(name, m):
    light, dark = literal(svg(m["light"])), literal(svg(m["dark"]))
    return f"        {name} => {light}" if light == dark else f"        {name} => if dark {{ {dark} }} else {{ {light} }}"


png = base64.b64decode(re.search(r'ANTIGRAVITY_ICON_DATA_URL =\s*"data:image/png;base64,([^"]+)"', icons).group(1))
picture = Image.open(io.BytesIO(png)).convert("RGBA").resize((32, 32), Image.LANCZOS)

font = TTFont(font_file)
glyphs, names = font.getGlyphSet(), font.getBestCmap()
letters = []
for c in "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789":
    pen = SVGPathPen(glyphs, ntos=lambda v: str(round(v)))
    glyphs[names[ord(c)]].draw(pen)
    letters.append(f"        '{c}' => {literal(pen.getCommands())}")

out = f'''/// Written by tools/app-icons/marks.py from T3 Code's provider icons and Liberation Mono Bold. Do not edit.
///
/// Covers [[mark_svg]], [[letter]].
namespace look

/// A provider's mark as an SVG file, by its driver. Drivers without one of their own get the ACP registry's, as in T3 Code.
priv fn mark_svg(driver: str, dark: bool) -> str {{
    match driver {{
{chr(10).join(arm(literal(k), m) for k, m in marks.items())}
{arm("_", registry)}
    }}
}}

/// Antigravity's mark, which is a picture: 32 by 32 pixels as RGBA in base64.
priv const ANTIGRAVITY: str = "{base64.b64encode(picture.tobytes()).decode()}"

/// Units of [[letter]] to the em, and how far each letter advances.
priv const EM: f32 = {font["head"].unitsPerEm}.0
priv const ADVANCE: f32 = {font["hmtx"][names[65]][0]}.0

/// The outline of a letter or digit as an SVG path, y up from the baseline.
priv fn letter(c: u8) -> str {{
    match c {{
{chr(10).join(letters)}
        _ => ""
    }}
}}
'''
target = pathlib.Path(__file__).parent / "../../app/look/mark_data.blood"
target.write_text(out)
print(len(out), "bytes")
