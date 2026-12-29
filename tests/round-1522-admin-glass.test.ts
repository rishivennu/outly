/**
 * R1522: Liquid Glass in the admin console (each admin's own pick, My account > Console look) and on the phone tab
 * bar (.mtab: the studio's MobileNav, which is also the installed app's bar, and the admin's AdminTabBar). Pure
 * cookie rules plus the wiring that keeps classic exactly as it was and the kit out of every classic bundle.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ADMIN_UI_CHANNEL, ADMIN_UI_COOKIE, adminUiCookie, readAdminUi } from "../lib/admin/ui-look";

const root = join(import.meta.dir, "..");
const read = (p: string) => readFileSync(join(root, p), "utf8").replace(/\r\n/g, "\n");

describe("R1522 admin look rules", () => {
  test("classic unless the cookie says glass", () => {
    expect(readAdminUi(undefined)).toBe("classic");
    expect(readAdminUi(null)).toBe("classic");
    expect(readAdminUi("")).toBe("classic");
    expect(readAdminUi("liquid")).toBe("classic");
    expect(readAdminUi("classic")).toBe("classic");
    expect(readAdminUi("glass")).toBe("glass");
  });
  test("the cookie is scoped to the console, a year, Lax", () => {
    expect(ADMIN_UI_COOKIE).toBe("outly-admin-ui");
    expect(adminUiCookie("glass")).toBe("outly-admin-ui=glass; Path=/admin; Max-Age=31536000; SameSite=Lax");
  });
  test("the console's tabs talk on their own channel, never the studio's", () => {
    expect(ADMIN_UI_CHANNEL).not.toBe("outlly:ui");
    const p = read("components/glass/UiStyleProvider.tsx");
    expect(p).toContain('const CHANNEL = "outlly:ui";');
    expect(p).toContain("channel = CHANNEL");
    expect(p).toContain("new BroadcastChannel(channel)");
  });
});

describe("R1522 provider", () => {
  test("the studio still saves on the account and tracks the change; a custom save does neither", () => {
    const p = read("components/glass/UiStyleProvider.tsx");
    expect(p).toContain('const r = save ? { style: await save(next) } : await api<{ style: UiStyle }>("/api/me/ui", { method: "POST", json: { style: next } });');
    expect(p).toContain('if (!save && prev !== r.style) track("ui_style_changed"');
    expect(p).toContain("}, [style, save]);");
  });
  test("the console wraps every shell in its own provider, offered, no intro card", () => {
    const l = read("app/admin/(panel)/layout.tsx");
    expect(l).toContain("const look = readAdminUi((await cookies()).get(ADMIN_UI_COOKIE)?.value);");
    const open = l.indexOf("<AdminUiProvider style={look}>");
    const shell = l.indexOf("<Shell admin=");
    const close = l.indexOf("</AdminUiProvider>");
    expect(open).toBeGreaterThan(0);
    expect(shell).toBeGreaterThan(open);
    expect(close).toBeGreaterThan(l.indexOf("</Shell>"));
    const a = read("components/admin/AdminUiProvider.tsx");
    expect(a).toContain("initial={{ style, offer: true, intro: false }} save={save} channel={ADMIN_UI_CHANNEL}");
    expect(a).toContain("document.cookie = adminUiCookie(style)");
  });
  test("My account has the Console look picker after the design picker", () => {
    const p = read("app/admin/(panel)/account/page.tsx");
    expect(p.indexOf("<LookPicker />")).toBeGreaterThan(p.indexOf("<DesignPicker current={design} />"));
    const k = read("components/admin/LookPicker.tsx");
    expect(k).toContain('name="admin-look"');
    expect(k).toContain('await set(s, "settings")');
  });
});

describe("R1522 tab bar glass", () => {
  test("the bar's glass is clear, frosted and still, and loads lazily", () => {
    const t = read("components/glass/TabBarGlass.tsx");
    expect(t).toContain('<GlassLayerSlot material="clear" tint={0.5} blur={16} swell={false} optics={OPTICS} />');
    expect(t).toContain('import type { GlassOptics } from "@/components/liquid-glass/glass-layer";');
    expect(t).not.toMatch(/^import \{[^}]*\} from "@\/components\/liquid-glass/m);
    expect(t).toContain("(prefers-reduced-transparency: reduce), (forced-colors: active)");
    expect(t).toContain('root.dataset.contrast === "more"');
  });
  for (const [file, cls, gate] of [
    ["components/shell/Nav.tsx", 'className="mtab web-only', 'const kit = useBarGlass();\n  const glass = kit && prefs.look === "glass";'],
    ["components/admin/AdminTabBar.tsx", 'className="admin-tabbar mtab', "const glass = useBarGlass();"],
  ] as const) {
    test(`${file}: the glass is the bar's first child, only on Liquid Glass`, () => {
      const s = read(file);
      expect(s).toContain(gate);
      const at = s.indexOf(cls);
      const host = s.indexOf('data-glass-host={glass ? "" : undefined}', at);
      const layer = s.indexOf("{glass && <TabBarGlass />}", at);
      const ind = s.indexOf('<span className="mtab-ind"', at);
      expect(host).toBeGreaterThan(at);
      expect(layer).toBeGreaterThan(host);
      expect(ind).toBeGreaterThan(layer);
    });
  }
  test("once the glass draws, the bar's CSS rim and sheen step aside", () => {
    expect(read("components/glass/glass-host.css")).toContain(".mtab[data-glass-host][data-glass-ready]::before,\n.mtab[data-glass-host][data-glass-ready]::after { display: none; }");
  });
});
