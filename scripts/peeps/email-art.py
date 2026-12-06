"""R1405: the email art in public/brand/email/daily, drawn from the site's own cast and logo.

- peep-<name>.png (1040x600, shown at 508x293): one Open Peeps figure from components/ui/art/peeps/data.ts on a flat
  brand tint with a lime disc, a dashed violet ring with three lime checks and a few sparkles.
- band.png (600x1200): the ink hero band (dot grid, small doodles) over white, so the band ends behind the lime card.
- sky.png (600x300): lavender with outlined clouds, behind the detail cards. swash.png: the lime highlighter.
- logo-dark.png / logo-light.png: the app's full lockup (components/brand/Logo.tsx: rocket 1.08em, gap 0.16em,
  "outlly" in Bricolage 700 at -0.045em, optical size 20) with the real rocket files, for the ink band and the footer.

Run from this folder: uv run --with playwright --with pillow python email-art.py   (needs Microsoft Edge)
"""
import base64, io, math, re
from pathlib import Path
from playwright.sync_api import sync_playwright
from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
PUB = ROOT / "public"
OUT = PUB / "brand" / "email" / "daily"
INK, LIME, VIOLET, PINK, CYAN, PAPER = "#131720", "#aef50a", "#7d3eea", "#ee2b8c", "#0babcb", "#fbfaf6"
TINT = {"lavender": "#ece2fd", "sky": "#d9f3f9", "pink": "#fde3ef", "warm": "#f3f0e6"}
SCENE = {"creator": "lavender", "growing": "sky", "established": "pink", "relax": "sky", "cheers": "pink", "reviewing": "lavender",
         "question": "warm", "approved": "sky", "working": "lavender", "ended": "warm", "numbers": "pink"}
SPARK = {"lavender": (PINK, CYAN), "sky": (VIOLET, PINK), "pink": (CYAN, VIOLET), "warm": (VIOLET, CYAN)}

data = (ROOT / "components" / "ui" / "art" / "peeps" / "data.ts").read_text(encoding="utf-8")
PEEPS = {m[1]: (m[2], m[3]) for m in re.finditer(r'(\w+): \{\s*viewBox: "([^"]+)",\s*markup:\s*`([^`]*)`', data)}
assert set(PEEPS) == set(SCENE), sorted(PEEPS)


def star(x, y, s, fill, stroke=INK):
    k = s * 0.28
    sw = 5 if s > 12 else 2.5
    d = f"M{x} {y-s} Q{x+k} {y-k} {x+s} {y} Q{x+k} {y+k} {x} {y+s} Q{x-k} {y+k} {x-s} {y} Q{x-k} {y-k} {x} {y-s}Z"
    return f'<path d="{d}" fill="{fill}" stroke="{stroke}" stroke-width="{sw}" stroke-linejoin="round"/>'


def check(x, y):
    return (f'<circle cx="{x}" cy="{y}" r="22" fill="{LIME}" stroke="{INK}" stroke-width="5"/>'
            f'<path d="M{x-10} {y+1} L{x-3} {y+8} L{x+11} {y-8}" fill="none" stroke="{INK}" stroke-width="5.5" stroke-linecap="round" stroke-linejoin="round"/>')


def scene(name):
    W, H = 1040, 600
    vbox, markup = PEEPS[name]
    vb = list(map(float, vbox.split()))
    fh = 790
    fw = fh * vb[2] / vb[3]
    fx, fy = (W - fw) / 2, 58
    cx, cy, r = W / 2, 700, 300
    ring = r + 58
    dots = "".join(f'<circle cx="{x}" cy="{y}" r="2.6" fill="{INK}" opacity=".10"/>' for x in range(20, W, 40) for y in range(20, H, 40))
    pts = [(cx + ring * math.cos(math.radians(a)), cy + ring * math.sin(math.radians(a))) for a in (-156, -24, -141)]
    s1, s2 = SPARK[SCENE[name]]
    return f'''<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}">
<defs><radialGradient id="disc" cx=".42" cy=".28" r=".8"><stop offset="0" stop-color="#d4ff5c"/><stop offset=".55" stop-color="{LIME}"/><stop offset="1" stop-color="#93d80a"/></radialGradient>
<clipPath id="card"><rect width="{W}" height="{H}" rx="40"/></clipPath></defs>
<g clip-path="url(#card)"><rect width="{W}" height="{H}" fill="{TINT[SCENE[name]]}"/>{dots}
<circle cx="{cx}" cy="{cy}" r="{ring}" fill="none" stroke="{VIOLET}" stroke-width="5" stroke-dasharray="4 16" stroke-linecap="round" opacity=".85"/>
<circle cx="{cx}" cy="{cy}" r="{r}" fill="url(#disc)" stroke="{INK}" stroke-width="6"/>
<svg x="{fx}" y="{fy}" width="{fw}" height="{fh}" viewBox="{vbox}" style="color:{INK};--peep-fill:{PAPER}">{markup}</svg>
{"".join(check(x, y) for x, y in pts)}
{star(118, 128, 44, s1)}{star(930, 104, 32, s2)}{star(978, 236, 17, LIME)}{star(70, 300, 19, LIME)}
<path d="M842 168 q18 -22 36 0 t36 0" fill="none" stroke="{INK}" stroke-width="5" stroke-linecap="round"/>
<path d="M150 236 q16 -18 32 0 t32 0" fill="none" stroke="{INK}" stroke-width="5" stroke-linecap="round" opacity=".9"/>
</g></svg>''', W, H


def band():
    W, H, INKH = 600, 1200, 420
    dots = "".join(f'<circle cx="{x}" cy="{y}" r="1.3" fill="#2f3748"/>' for x in range(12, W, 24) for y in range(12, INKH, 24))
    edge = "#0b0e14"
    doodles = (star(552, 34, 13, LIME, edge) + star(516, 58, 7, PINK, edge) + star(14, 286, 8, CYAN, edge) + star(588, 262, 7, VIOLET, edge)
               + f'<path d="M462 34 q8 -10 16 0 t16 0 t16 0" fill="none" stroke="{LIME}" stroke-width="3" stroke-linecap="round"/>'
               + f'<circle cx="14" cy="186" r="6" fill="none" stroke="{PINK}" stroke-width="2.5"/>'
               + f'<circle cx="587" cy="166" r="5" fill="none" stroke="{LIME}" stroke-width="2.5"/>')
    doodles = doodles.replace('stroke-width="5"', 'stroke-width="2.5"')
    return f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}"><rect width="{W}" height="{H}" fill="#ffffff"/><rect width="{W}" height="{INKH}" fill="{INK}"/>{dots}{doodles}</svg>', W, H


def cloud(x, y, s):
    parts = [(0, 0, 1), (-0.9, 0.28, .72), (0.95, 0.3, .7), (-0.35, -0.42, .66), (0.45, -0.36, .6)]
    circ = "".join(f'<circle cx="{x + dx * 100 * s}" cy="{y + dy * 100 * s}" r="{rr * 100 * s}"/>' for dx, dy, rr in parts)
    base = f'<rect x="{x - 150 * s}" y="{y + 10 * s}" width="{300 * s}" height="{70 * s}" rx="{35 * s}"/>'
    return f'<g fill="#ffffff" stroke="{INK}" stroke-width="2.5">{circ}{base}</g><g fill="#ffffff">{circ}{base}</g>'


def sky():
    W, H = 600, 300
    body = (cloud(40, 34, .36) + cloud(566, 70, .3) + cloud(600, 250, .26) + cloud(-6, 236, .22)
            + star(150, 22, 7, PINK) + star(470, 18, 6, CYAN) + star(560, 160, 5, LIME) + star(30, 140, 5, LIME))
    return f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}"><rect width="{W}" height="{H}" fill="#ece2fd"/>{body}</svg>', W, H


def swash():
    W, H = 640, 56
    d = "M10 30 C 120 14, 330 8, 520 10 C 580 11, 620 14, 632 20 C 636 30, 626 38, 600 40 C 430 42, 250 44, 90 50 C 40 52, 12 50, 8 42 C 6 36, 7 32, 10 30 Z"
    return f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}"><path d="{d}" fill="{LIME}"/></svg>', W, H


def b64(p):
    return base64.b64encode((PUB / p).read_bytes()).decode()


LOCKUPS = {"logo-dark": ("brand/rocket/rocket-256.webp", "#f6f4ee"), "logo-light": ("brand/rocket/rocket-lime-ink-256.webp", INK)}


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    jobs = {f"peep-{n}": scene(n) for n in PEEPS}
    jobs.update({"band": band(), "sky": sky(), "swash": swash()})
    font = b64("brand/email/fonts/bricolage-grotesque-latin.woff2")
    with sync_playwright() as pw:
        b = pw.chromium.launch(channel="msedge", headless=True)
        pg = b.new_page(device_scale_factor=1)
        for name, (svg, W, H) in jobs.items():
            pg.set_viewport_size({"width": W, "height": H})
            pg.set_content(f'<html><body style="margin:0;background:transparent">{svg}</body></html>')
            im = Image.open(io.BytesIO(pg.locator("svg").first.screenshot(omit_background=True))).convert("RGBA")
            im.quantize(colors=96 if name.startswith("peep") else 48, method=Image.FASTOCTREE, dither=Image.Dither.NONE).save(OUT / f"{name}.png", optimize=True)
            print(name, im.size)
        pg = b.new_page(device_scale_factor=2, viewport={"width": 800, "height": 300})
        for name, (rocket, color) in LOCKUPS.items():
            pg.set_content(f"""<html><head><style>@font-face{{font-family:B;font-weight:400 800;src:url(data:font/woff2;base64,{font}) format('woff2')}}
body{{margin:0;background:transparent}} #l{{display:inline-flex;align-items:center;gap:.16em;line-height:1;font-size:100px;padding:10px}}
#l img{{width:1.08em;height:1.08em;object-fit:contain}}
#l span{{font-family:B;font-weight:700;font-optical-sizing:none;font-variation-settings:'opsz' 20;letter-spacing:-0.045em;color:{color}}}</style></head>
<body><div id="l"><img src="data:image/webp;base64,{b64(rocket)}"><span>outlly</span></div></body></html>""")
            pg.wait_for_timeout(300)
            assert pg.evaluate("document.fonts.check('700 100px B')")
            im = Image.open(io.BytesIO(pg.locator("#l").screenshot(omit_background=True))).convert("RGBA")
            im = im.crop(im.getbbox())
            c = Image.new("RGBA", (im.width + 8, im.height + 8), (0, 0, 0, 0))
            c.paste(im, (4, 4))
            c.resize((round(c.width * 120 / c.height), 120), Image.LANCZOS).save(OUT / f"{name}.png", optimize=True)
            print(name)
        b.close()


if __name__ == "__main__":
    main()
