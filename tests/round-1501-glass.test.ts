/**
 * R1501: Liquid Glass (components/liquid-glass, MIT) as an opt-in look for the studio. Classic stays everyone's
 * default and renders exactly as before; the glass is offered the way the dock was (a one-time card, Settings >
 * Personalization, Admin > Dashboard style), saved on the account, and its code only loads for people who pick it.
 * Pure rules, the account round trip against the test database, the Tailwind 3 shim for the kit's v4 classes, and
 * the wiring that keeps the kit out of every classic bundle.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { parseUiPrefs } from "../lib/nav-config";
import { GLASS_DEFAULT, GLASS_INTRO_VERSION, glassIntroEligible, isUiStyle, normalizeGlass, resolveUi } from "../lib/ui-style";

const root = join(import.meta.dir, "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");
const walk = (dir: string, out: string[] = []): string[] => {
  for (const f of readdirSync(join(root, dir))) {
    const p = `${dir}/${f}`;
    if (statSync(join(root, p)).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
};

let db: typeof import("../lib/db").db;
let prefs: typeof import("../lib/ui-prefs");
const tag = `r1501g${Date.now().toString(36)}`;
let n = 0;
beforeAll(async () => {
  db = (await import("../lib/db")).db;
  prefs = await import("../lib/ui-prefs");
});
afterAll(async () => {
  await db.user.deleteMany({ where: { email: { startsWith: tag } } });
});
const mkUser = async () => {
  n += 1;
  return db.user.create({ data: { name: `Creator ${n}`, email: `${tag}-u${n}@test.dev`, passwordHash: "x" } });
};

describe("R1501 rules", () => {
  test("classic is the default; the glass only while offered and picked", () => {
    expect(GLASS_DEFAULT).toEqual({ offer: true, intro: true });
    expect(resolveUi(GLASS_DEFAULT, undefined)).toBe("classic");
    expect(resolveUi(GLASS_DEFAULT, null)).toBe("classic");
    expect(resolveUi(GLASS_DEFAULT, "classic")).toBe("classic");
    expect(resolveUi(GLASS_DEFAULT, "glass")).toBe("glass");
    expect(resolveUi({ offer: false, intro: true }, "glass")).toBe("classic");
  });
  test("a saved config is read leniently", () => {
    expect(normalizeGlass(null)).toEqual(GLASS_DEFAULT);
    expect(normalizeGlass({ offer: false })).toEqual({ offer: false, intro: true });
    expect(normalizeGlass({ offer: "yes" as unknown as boolean, intro: false })).toEqual({ offer: true, intro: false });
    expect(isUiStyle("glass")).toBe(true);
    expect(isUiStyle("liquid")).toBe(false);
  });
  test("the card: offered, switched on, on classic, never tried, not answered for this version", () => {
    const cfg = GLASS_DEFAULT;
    expect(glassIntroEligible({ cfg, prefs: { v: 1 } })).toBe(true);
    expect(glassIntroEligible({ cfg: { offer: false, intro: true }, prefs: { v: 1 } })).toBe(false);
    expect(glassIntroEligible({ cfg: { offer: true, intro: false }, prefs: { v: 1 } })).toBe(false);
    expect(glassIntroEligible({ cfg, prefs: { v: 1, ui: "glass" } })).toBe(false);
    expect(glassIntroEligible({ cfg, prefs: { v: 1, ui: "classic", glassTried: true } })).toBe(false);
    expect(glassIntroEligible({ cfg, prefs: { v: 1, glassIntro: { v: GLASS_INTRO_VERSION, state: "dismissed", at: "" } } })).toBe(false);
    expect(glassIntroEligible({ cfg, prefs: { v: 1, glassIntro: { v: GLASS_INTRO_VERSION - 1, state: "dismissed", at: "" } } })).toBe(true);
  });
  test("uiPrefs keep the glass fields and drop junk", () => {
    const raw = JSON.stringify({ v: 1, ui: "glass", glassTried: true, glassIntro: { v: 1, state: "tried", at: "2026-12-17T00:00:00.000Z" } });
    expect(parseUiPrefs(raw)).toEqual({ v: 1, ui: "glass", glassTried: true, glassIntro: { v: 1, state: "tried", at: "2026-12-17T00:00:00.000Z" } });
    expect(parseUiPrefs(JSON.stringify({ v: 1, ui: "neon", glassTried: "yes", glassIntro: { v: "1", state: "maybe" } }))).toEqual({ v: 1 });
  });
});

describe("R1501 on the account", () => {
  test("picking the glass is saved and marks it tried; going back to classic keeps tried, so the card never returns", async () => {
    const u = await mkUser();
    await prefs.patchUiPrefs(u.id, (p) => ({ ...p, ui: "glass", glassTried: true }));
    const back = await prefs.patchUiPrefs(u.id, (p) => ({ ...p, ui: "classic" }));
    expect(back.ui).toBe("classic");
    expect(back.glassTried).toBe(true);
    expect(glassIntroEligible({ cfg: GLASS_DEFAULT, prefs: back })).toBe(false);
    const row = await db.user.findUnique({ where: { id: u.id }, select: { uiPrefs: true } });
    expect(parseUiPrefs(row?.uiPrefs).ui).toBe("classic");
  });
  test("the glass fields sit beside the dock's, neither overwrites the other", async () => {
    const u = await mkUser();
    await prefs.patchUiPrefs(u.id, (p) => ({ ...p, nav: "dock", navTried: true }));
    const after = await prefs.patchUiPrefs(u.id, (p) => ({ ...p, ui: "glass", glassTried: true }));
    expect(after).toMatchObject({ nav: "dock", navTried: true, ui: "glass", glassTried: true });
  });
});

describe("R1501 routes", () => {
  test("POST /api/me/ui: classic always, the glass only while offered (403 locked), saved on the real account", () => {
    const r = read("app/api/me/ui/route.ts");
    expect(r).toContain("z.object({ style: z.enum(UI_STYLES) }).strict()");
    expect(r).toContain('if (style === "glass" && !normalizeGlass(await getConfig("glass")).offer) throw new HttpError(403');
    expect(r).toContain('patchUiPrefs(realUserId(user), (p) => ({ ...p, ui: style, ...(style === "glass" ? { glassTried: true } : {}) }))');
    expect(r).toContain("limit: [30, 60_000]");
  });
  test("POST /api/me/ui/intro records this version's answer; tried marks the glass tried", () => {
    const r = read("app/api/me/ui/intro/route.ts");
    expect(r).toContain('z.enum(["dismissed", "tried"])');
    expect(r).toContain("glassIntro: { v: GLASS_INTRO_VERSION, state, at: new Date().toISOString() }");
    expect(r).toContain('...(state === "tried" ? { glassTried: true } : {})');
  });
  test("the admin switch needs the site permission and only takes the two flags", () => {
    const r = read("app/api/admin/glass/route.ts");
    expect(r.match(/adminRoute\("site"/g)?.length).toBe(2);
    expect(r).toContain("z.object({ offer: z.boolean().optional(), intro: z.boolean().optional() }).strict()");
    expect(read("lib/settings.ts")).toContain("glass: GLASS_DEFAULT as GlassConfig");
  });
});

describe("R1501 wiring", () => {
  test("the studio layout reads the look alongside the rest and wraps every studio piece in the provider", () => {
    const l = read("app/(studio)/layout.tsx");
    expect(l).toMatch(/const \[\{ live, site, notice, install, welcome \}, h, jar, sid, nav, autoReplies, r3, ui\] = await Promise\.all\(\[[\s\S]*?uiFor\(\),\n  \]\);/);
    const open = l.indexOf("<UiStyleProvider initial={ui}>");
    expect(open).toBeGreaterThan(l.indexOf("<ToastProvider>"));
    expect(open).toBeLessThan(l.indexOf("<NavStyleProvider initial={nav}>"));
    expect(l.indexOf("</UiStyleProvider>")).toBeGreaterThan(l.indexOf("<InstallPrompt"));
    expect(l.indexOf("</UiStyleProvider>")).toBeLessThan(l.indexOf("</ToastProvider>"));
    expect(l).toContain("{!viewing && <GlassIntro />}");
    expect(l.indexOf("<GlassIntro />")).toBeGreaterThan(l.indexOf("<NavIntro />"));
    expect(l.indexOf("<GlassIntro />")).toBeLessThan(l.indexOf("</NavStyleProvider>"));
  });
  test("uiFor never throws and reads the cached user", () => {
    const s = read("lib/ui-style-server.ts");
    expect(s).toContain('import "server-only";');
    expect(s).toContain('Promise.all([getConfig("glass"), getCurrentUser()])');
    expect(s).toContain("return { ...UI_STATE_CLASSIC };");
  });
  test("the card waits its turn: never with the dock card, a dialog, the tour or another corner card, never while writing", () => {
    const c = read("components/glass/GlassIntro.tsx");
    expect(c).toContain('aria-label="Meet Liquid Glass"');
    expect(c).toContain('role="region"');
    expect(c).toContain("const dockFirst = useRef(nav.intro && nav.canSwitch && nav.style === \"sidebar\");");
    for (const s of ['[role="dialog"]', '[aria-labelledby="cc-title"]', '[aria-label="Meet your new Outlly dock"]', '[aria-label="Install Outlly"]', '[aria-labelledby="fb-title"]']) expect(c).toContain(s);
    expect(c).toContain('window.addEventListener("outly:tour", onTour);');
    expect(c).toContain("const BUSY_PATHS = /^\\/(create|clipper|editor|agent)(\\/|$)/;"); // R1562 added the Editor
    expect(c).toContain('Try Liquid Glass');
    expect(c).toContain('Maybe Later');
    expect(c).toContain('await set("glass", "intro");');
    expect(c).toContain('void introDone("tried");');
    expect(c).toContain('void introDone("dismissed");');
    // The other corner cards wait for it in turn.
    expect(read("components/shell/FeedbackPrompt.tsx")).toContain('[aria-label="Meet Liquid Glass"]');
    expect(read("components/shell/InstallPrompt.tsx")).toContain('[aria-label="Meet Liquid Glass"]');
  });
  test("Settings > Personalization offers the look right after the navigation; hidden while not offered", () => {
    const v = read("components/settings/SettingsView.tsx");
    expect(v).toContain("<NavStylePref />\n          <UiStylePref />");
    const p = read("components/settings/UiStylePref.tsx");
    expect(p).toContain("if (!ui || !ui.offer) return null;");
    expect(p).toContain('set(s, "settings")');
    expect(p).toContain('type="radio" name="ui-style"');
  });
  test("Admin > Dashboard style has the Liquid Glass switches", () => {
    const a = read("app/admin/(panel)/dashboard/page.tsx");
    expect(a).toContain('getConfig("glass").then(normalizeGlass)');
    expect(a).toContain("<GlassPicker initial={glass} />");
    expect(read("components/admin/GlassPicker.tsx")).toContain('adminApi<{ glass: GlassConfig }>("/api/admin/glass", { method: "PUT", json: patch })');
  });
});

describe("R1501 the kit stays out of classic bundles", () => {
  const files = [...walk("app"), ...walk("components"), ...walk("lib")].filter((f) => /\.(tsx?|css)$/.test(f));
  test("only components/glass/kit/* imports the kit at run time; everything else goes through the lazy slots", () => {
    const bad: string[] = [];
    for (const f of files) {
      if (f.startsWith("components/liquid-glass/") || f.startsWith("components/glass/kit/")) continue;
      const src = read(f);
      for (const m of src.matchAll(/^import\s+(type\s+)?[^;]*?from\s+["']([^"']+)["']/gm)) {
        const spec = m[2];
        const kit = spec.includes("liquid-glass/") || spec.startsWith("@ui-sdk/") || /(^|\/)kit\//.test(spec) || spec.includes("tw3-shim.css") || spec.includes("glass-host.css");
        if (kit && !m[1]) bad.push(`${f}: ${spec}`);
      }
      for (const m of src.matchAll(/^import\s+["']([^"']+)["']/gm)) {
        if (m[1].includes("liquid-glass/") || m[1].includes("tw3-shim.css") || m[1].includes("glass-host.css")) bad.push(`${f}: ${m[1]}`);
      }
      for (const m of src.matchAll(/import\(\s*["']([^"']+)["']\s*\)/g)) {
        if ((m[1].includes("liquid-glass/") || /(^|\/)kit\//.test(m[1])) && f !== "components/glass/lazy.tsx") bad.push(`${f}: import(${m[1]})`);
      }
    }
    expect(bad).toEqual([]);
  });
  test("the lazy slots load exactly the four kit chunks (R1503: the Sweep is the fourth)", () => {
    const z = read("components/glass/lazy.tsx");
    expect([...z.matchAll(/import\("([^"]+)"\)/g)].map((m) => m[1]).sort()).toEqual(["./kit/layer", "./kit/lens", "./kit/sweep", "./kit/switch"]);
    for (const k of ["layer", "lens", "switch"]) {
      const s = read(`components/glass/kit/${k}.tsx`);
      expect(s).toContain('import "../tw3-shim.css";');
      expect(s).toContain('import "../glass-host.css";');
    }
  });
  test("glass pieces only draw in the browser after hydration, inside the studio's provider", () => {
    const p = read("components/glass/UiStyleProvider.tsx");
    // Without WebGL2 the kit draws nothing, so the page stays fully classic (no flattened buttons, no layer chunk).
    expect(p).toContain("return live && c?.style === \"glass\" && hasWebGL2();");
    expect(p).toContain('if (style !== "glass" || !hasWebGL2()) return;');
    expect(p).toContain("useSyncExternalStore(noop, () => true, () => false)");
    // The switch never vanishes: classic until its chunk arrives, and wherever WebGL2 is missing.
    expect(read("components/glass/lazy.tsx")).toContain("if (!hasWebGL2()) return <>{fallback}</>;");
  });
  test("a classic Button renders exactly as before (same element, same classes, no wrapper)", () => {
    const b = read("components/ui/button.tsx");
    expect(b).toContain("if (!layer) return <Comp ref={ref} className={cls} {...props}>{children}</Comp>;");
    expect(b).toContain("const cls = cn(buttonVariants({ variant, size }), phone, className);");
  });
  test("the kit is the MIT original, with its licence", () => {
    expect(read("components/liquid-glass/LICENSE")).toContain("MIT License");
    const pkg = JSON.parse(read("package.json"));
    expect(pkg.dependencies["@ui-sdk/core"]).toBe("0.1.0-beta.13");
    expect(pkg.dependencies["@ui-sdk/react"]).toBe("0.1.0-beta.13");
  });
});

/** Every Tailwind v4 class of the kit that Tailwind 3 makes nothing for, written out in components/glass/tw3-shim.css. */
const GAPS: string[] = ["bg-current/8", "bg-current/10", "bg-current/15", "hover:bg-current/15", "text-current/50", "text-current/70", "placeholder:text-current/50", "bg-black/(--glass-dialog-dim)", "bg-white/(--glass-card-tint)", "bg-white/(--glass-toast-tint)", "bg-white/(--glass-accordion-tint)", "dark:bg-black/(--glass-toast-tint)", "dark:bg-black/(--glass-accordion-tint)", "dark:bg-[#282828]/(--glass-card-tint-dark)", "backdrop-blur-(--glass-card-blur)", "backdrop-blur-(--glass-toast-blur)", "backdrop-blur-(--glass-accordion-blur)", "h-(--toast-front-height)", "origin-(--transform-origin)", "group-[:not([data-front])]/toast:opacity-(--glass-toast-open)", "border-black/8", "dark:border-white/8", "ring-black/8", "dark:ring-white/8", "dark:data-[highlighted]:bg-white/12", "size-5.5", "px-4.5", "gap-0!", "px-0!", "size-9!", "[&_svg]:size-5!", "outline-none!", "overflow-visible!", "motion-reduce:scale-100!", "motion-reduce:blur-none!", "duration-[250ms]", "duration-[320ms]", "duration-[400ms]", "duration-[450ms]", "duration-[150ms,150ms,0s]", "duration-[300ms,300ms,0s]", "delay-[150ms,150ms,0s]", "delay-[200ms,200ms,0s]", "group-data-[closed]/panel:duration-[120ms]", "group-data-[open]/item:delay-[0s,0s,150ms]", "group-data-[open]/item:duration-[150ms,150ms,0s]", "ease-[cubic-bezier(.2,.8,.2,1)]", "ease-[cubic-bezier(0.22,1,0.36,1)]", "ease-[cubic-bezier(0.23,1,0.32,1)]", "ease-[cubic-bezier(0.4,0,0.6,1)]", "in-data-disabled:cursor-default", "in-data-disabled:opacity-50", "in-data-dragging:cursor-grabbing", "in-data-invalid:text-[#FF3B30]", "dark:in-data-invalid:text-[#FF453A]", "in-data-reel-intro:opacity-0", "focus-visible:not-data-pressed:ring-2", "focus-visible:not-data-pressed:ring-[#3291FF]", "data-pressed:opacity-0", "data-[highlighted]:bg-current/10", "data-[open]:bg-current/10", "data-[highlighted]:bg-black/8", "data-[closed]:not-[[hidden=until-found]]:invisible", "group-data-[ending-style]/toast:invisible!", "@container"];

describe("R1501 the Tailwind 3 shim", () => {
  const shim = read("components/glass/tw3-shim.css");
  const kitSrc = walk("components/liquid-glass").filter((f) => /\.tsx?$/.test(f)).map((f) => [f, read(f)] as const);
  const esc = (c: string) => c.replace(/[^A-Za-z0-9_-]/g, (ch) => `\\${ch}`);
  const inCss = (css: string, cls: string, comma = false) => {
    const e = `.${comma ? esc(cls).replace(/\\,/g, "\\2c ") : esc(cls)}`;
    for (let i = css.indexOf(e); i >= 0; i = css.indexOf(e, i + 1)) {
      const next = css[i + e.length];
      if (next === undefined || !/[A-Za-z0-9_\\-]/.test(next)) return true;
    }
    return false;
  };
  test("every gap has its rule in the shim, and is still used by the kit", () => {
    expect(GAPS.filter((c) => !inCss(shim, c))).toEqual([]);
    expect(GAPS.filter((c) => !kitSrc.some(([, s]) => s.includes(c)))).toEqual([]);
  });
  test("every class the kit writes in a className is made by Outlly's Tailwind 3 or by the shim", async () => {
    const toks = new Set<string>();
    for (const [, src] of kitSrc) {
      // Usage examples in the kit's comments are not classes.
      const s = src.replace(/^\s*\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
      for (const m of s.matchAll(/className=(?:"([^"]*)"|\{\s*`((?:[^`\\]|\\.)*)`\s*\}|\{\s*'([^']*)'\s*\})/g)) {
        for (const t of (m[1] ?? m[2] ?? m[3]).replace(/\$\{[^}]*\}/g, " ").split(/\s+/)) if (t) toks.add(t);
      }
    }
    expect(toks.size).toBeGreaterThan(200);
    const postcss = (await import("postcss")).default;
    const tailwind = (await import("tailwindcss")).default;
    const loadConfig = (await import("tailwindcss/loadConfig")).default;
    const cfg = loadConfig(join(root, "tailwind.config.ts"));
    const list = [...toks];
    const html = list.map((t) => `<div class="${t.replace(/"/g, "&quot;")}"></div>`).join("\n");
    const warn = console.warn;
    console.warn = () => {};
    let css = "";
    try {
      css = (await postcss([tailwind({ ...cfg, content: [{ raw: html }], corePlugins: { preflight: false } })]).process("@tailwind utilities;", { from: undefined })).css;
    } finally {
      console.warn = warn;
    }
    // The kit's own CSS (the counter's .t-reel) is not Tailwind.
    const own = (t: string) => kitSrc.some(([, s]) => s.includes(`.${t}{`) || s.includes(`.${t} {`));
    expect(list.filter((t) => !inCss(css, t, true) && !inCss(shim, t) && !own(t))).toEqual([]);
  }, 60_000);
});
