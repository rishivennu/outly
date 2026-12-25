/**
 * R1585 (Phase 7 of the Editor brief): rolling device rendering out by a switch. Who is offered making videos on
 * their own device (rollout-core), how the page hears it, and the wiring: the admin's card, the two routes, the
 * export window and Shorts Clipper. Making videos on Outlly's servers never depends on the switch.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";

import * as l from "../lib/render/load-core";
import * as r from "../lib/render/rollout-core";

const read = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const ids = Array.from({ length: 4000 }, (_, i) => `cm${(i * 2654435761 >>> 0).toString(36)}studio${i}`);

describe("R1585 rollout-core: who is offered device rendering", () => {
  test("as shipped it is offered to every studio, in both places", () => {
    expect(r.ROLLOUT_DEFAULT).toEqual({ editor: true, clipper: true, percent: 100 });
    expect(r.normalizeRollout(null)).toEqual(r.ROLLOUT_DEFAULT);
    expect(r.normalizeRollout({})).toEqual(r.ROLLOUT_DEFAULT);
    expect(r.offerFor(r.ROLLOUT_DEFAULT, "anyone")).toEqual(r.OFFER_OPEN);
  });
  test("a stored value is read safely: wrong types fall back, the share stays between 0 and 100", () => {
    expect(r.normalizeRollout({ editor: false, clipper: "yes" as unknown as boolean, percent: 25 })).toEqual({ editor: false, clipper: true, percent: 25 });
    expect(r.normalizeRollout({ percent: 250 }).percent).toBe(100);
    expect(r.normalizeRollout({ percent: -4 }).percent).toBe(0);
    expect(r.normalizeRollout({ percent: 12.6 }).percent).toBe(13);
    expect(r.normalizeRollout({ percent: Number.NaN }).percent).toBe(100);
    expect(r.normalizeRollout({ percent: "50" as unknown as number }).percent).toBe(100);
  });
  test("a studio's place is fixed, between 0 and 99, and spread evenly enough", () => {
    for (const id of ids.slice(0, 200)) {
      const b = r.bucketOf(id);
      expect(b).toBe(r.bucketOf(id));
      expect(Number.isInteger(b) && b >= 0 && b < 100).toBe(true);
    }
    for (const pct of [5, 10, 25, 50]) {
      const share = ids.filter((id) => r.bucketOf(id) < pct).length / ids.length;
      expect(Math.abs(share - pct / 100)).toBeLessThan(0.03);
    }
    expect(r.bucketOf("")).toBeGreaterThanOrEqual(0);
  });
  test("growing the share only adds studios: nobody who had it loses it", () => {
    let had = new Set<string>();
    for (const percent of [0, ...r.ROLLOUT_STEPS]) {
      const now = new Set(ids.filter((id) => r.offerFor({ editor: true, clipper: true, percent }, id).editor));
      for (const id of had) expect(now.has(id)).toBe(true);
      had = now;
    }
    expect(had.size).toBe(ids.length);
    expect(ids.some((id) => r.offerFor({ editor: true, clipper: true, percent: 0 }, id).editor)).toBe(false);
  });
  test("each place has its own switch, and the share applies to both", () => {
    const inId = ids.find((id) => r.bucketOf(id) < 10)!;
    const outId = ids.find((id) => r.bucketOf(id) >= 10)!;
    expect(r.offerFor({ editor: true, clipper: false, percent: 100 }, inId)).toEqual({ editor: true, clipper: false });
    expect(r.offerFor({ editor: false, clipper: true, percent: 100 }, inId)).toEqual({ editor: false, clipper: true });
    expect(r.offerFor({ editor: true, clipper: true, percent: 10 }, inId)).toEqual(r.OFFER_OPEN);
    expect(r.offerFor({ editor: true, clipper: true, percent: 10 }, outId)).toEqual(r.OFFER_CLOSED);
    expect(r.offerFor({ editor: false, clipper: false, percent: 100 }, inId)).toEqual(r.OFFER_CLOSED);
  });
  test("the page only believes a clear answer: anything else leaves the offer as it was", () => {
    expect(r.readOffer({ editor: false, clipper: true })).toEqual({ editor: false, clipper: true });
    expect(r.readOffer(undefined)).toEqual(r.OFFER_OPEN);
    expect(r.readOffer("no")).toEqual(r.OFFER_OPEN);
    expect(r.readOffer({ editor: "false" })).toEqual(r.OFFER_OPEN);
    expect(r.readOffer(null, r.OFFER_CLOSED)).toEqual(r.OFFER_CLOSED);
    expect(r.readOffer({ clipper: true }, r.OFFER_CLOSED)).toEqual({ editor: false, clipper: true });
  });
  test("the admin's line says what the choice means, in plain words", () => {
    expect(r.rolloutLine(r.ROLLOUT_DEFAULT)).toBe("Offered to every studio in the Editor and Shorts Clipper.");
    expect(r.rolloutLine({ editor: true, clipper: false, percent: 25 })).toBe("Offered to about 25 in 100 studios in the Editor. The rest make videos on Outlly's servers.");
    expect(r.rolloutLine({ editor: false, clipper: true, percent: 100 })).toBe("Offered to every studio in Shorts Clipper.");
    expect(r.rolloutLine({ editor: false, clipper: false, percent: 100 })).toContain("Off.");
    expect(r.rolloutLine({ editor: true, clipper: true, percent: 0 })).toContain("nobody is offered it");
    for (const c of [r.ROLLOUT_DEFAULT, { editor: false, clipper: false, percent: 50 }, { editor: true, clipper: true, percent: 5 }]) expect(r.rolloutLine(c)).not.toMatch(/\u2014|\u2013/);
  });
});

describe("R1585 wiring", () => {
  test("the setting is stored with the others and read through one server function", () => {
    const settings = read("lib/settings.ts");
    expect(settings).toContain('import { ROLLOUT_DEFAULT, type DeviceRollout } from "./render/rollout-core";');
    expect(settings).toContain("rendering: ROLLOUT_DEFAULT as DeviceRollout,");
    const server = read("lib/render/rollout.ts");
    expect(server).toContain('import "server-only";');
    expect(server).toContain('offerFor(normalizeRollout(await getConfig("rendering")), studioId)');
    // A settings read that fails leaves the offer as shipped; it never takes the server export away, which doesn't read it.
    expect(server).toContain("return OFFER_OPEN;");
    expect(read("lib/editor/export.ts")).not.toContain("rollout");
  });
  test("a signed-in studio asks for its own offer; only an admin changes the switch", () => {
    const mine = read("app/api/me/rendering/route.ts");
    expect(mine).toContain("export const GET = route(");
    expect(mine).toContain("json({ device: await deviceOffer(user.id) }");
    expect(mine).toContain('"cache-control": "private, no-store"');
    expect(mine).not.toContain("auth: false");
    const admin = read("app/api/admin/rendering/route.ts");
    expect(admin).toContain('export const GET = adminRoute("platforms"');
    expect(admin).toContain("export const PUT = adminRoute(");
    expect(admin).toContain("z.number().int().min(0).max(100)");
    expect(admin).toContain(".strict()");
    expect(admin).toContain('saveConfig("rendering", b)');
    expect(admin).toContain("adminEvent(");
  });
  test("the admin's card sits under the Editor switch and saves each choice at once", () => {
    const page = read("app/admin/(panel)/platforms/page.tsx");
    expect(page).toContain('getConfig("rendering").then(normalizeRollout)');
    expect(page.indexOf("<DeviceRenderCard initial={rendering} load={load} />")).toBeGreaterThan(page.indexOf("<EditorTabCard initial={editorTab} />"));
    const card = read("components/admin/DeviceRenderCard.tsx");
    expect(card).toContain('adminApi<{ rendering: DeviceRollout }>("/api/admin/rendering", { method: "PUT", json: patch })');
    expect(card).toContain("setCfg(prev);");
    expect(card).toContain('label="Editor exports"');
    expect(card).toContain('label="Shorts Clipper clips"');
    expect(card).toContain('role="radiogroup" aria-label="Share of studios"');
    expect(card).toContain("min-h-11");
    expect(card).toContain("ROLLOUT_STEPS.map");
    expect(read("components/admin/EditorTabCard.tsx")).toContain("Exports are made on the creator's device or on Outlly's servers");
  });
  test("the page keeps one answer, asks again only after a while, and a failed request changes nothing", () => {
    const offer = read("lib/client/render/offer.ts");
    expect(offer).toContain("let offer: DeviceOffer = OFFER_OPEN;");
    expect(offer).toContain('api<{ device?: unknown }>("/api/me/rendering")');
    expect(offer).toContain("if (askedAt && now - askedAt < OFFER_FRESH_MS) return Promise.resolve();");
    expect(offer).toContain(".catch(() => {})");
    expect(offer).toContain("useSyncExternalStore(subscribe, get, getServer)");
    expect(offer).toContain("setCan(offered && might())");
  });
  test("the export window hides On this device when it isn't offered, and goes back to the servers", () => {
    const modal = read("components/editor/export/ExportModal.tsx");
    expect(modal).toContain("const offered = useDeviceOffer().editor;");
    expect(modal).toContain("const files = offered ? projectFiles : undefined;");
    // Asked when the editor opens and again each time the window is opened.
    expect(modal.split("void refreshDeviceOffer();").length - 1).toBe(2);
    expect(modal).toContain('if (!offered && where === "device" && !run && !result) setWhere("server");');
    // The whole Where choice is drawn only with the project's files, so without the offer it isn't there at all.
    expect(modal).toContain("{files && (");
    expect(modal).toContain('data-testid="export-where-server"');
  });
  test("Shorts Clipper offers Make on this device only where it is offered", () => {
    for (const f of ["components/clipper/ReviewScreen.tsx", "components/clipper/ClipEditor.tsx"]) {
      const src = read(f);
      expect(src).toContain("const device = useDeviceClips(mightRenderOnDevice);");
      expect(src).not.toContain("setDevice(");
    }
  });
  test("the rollout notes say what was measured and what was not", () => {
    expect(existsSync("docs/editor-rollout.md")).toBe(true);
    const doc = read("docs/editor-rollout.md");
    expect(doc).toContain("## Not tested");
    expect(doc).toContain("No real phone or tablet");
    expect(doc).not.toMatch(/\u2014/);
    expect(doc).not.toMatch(/[A-Z]:[\\/]Users/);
  });
});

describe("R1585 load-core: what the servers rendered, week against week", () => {
  const at = Date.UTC(2026, 11, 25, 12);
  const d = (ms: number) => new Date(at - ms);
  test("the two windows are the last 7 days and the 7 days before, with no gap or overlap", () => {
    const w = l.loadWindows(at);
    expect(w.to).toBe(at);
    expect(w.to - w.mid).toBe(l.WEEK_MS);
    expect(w.mid - w.from).toBe(l.WEEK_MS);
  });
  test("a clip record says who made it; anything unreadable counts as the creator's device and adds no server time", () => {
    expect(l.readClipRecord(JSON.stringify({ mediaId: "m", executor: "server", ms: 42_000 }))).toEqual({ server: true, seconds: 42 });
    expect(l.readClipRecord(JSON.stringify({ mediaId: "m" }))).toEqual({ server: false, seconds: 0 });
    expect(l.readClipRecord(JSON.stringify({ executor: "server", ms: "long" }))).toEqual({ server: true, seconds: 0 });
    expect(l.readClipRecord(JSON.stringify({ executor: "browser", ms: 9000 }))).toEqual({ server: false, seconds: 0 });
    expect(l.readClipRecord("{not json")).toEqual({ server: false, seconds: 0 });
    expect(l.readClipRecord(null)).toEqual({ server: false, seconds: 0 });
  });
  test("a week adds up exports, clips and the servers' time; an export with no start adds no time", () => {
    const w = l.sumWeek(
      [{ startedAt: d(100_000), finishedAt: d(40_000) }, { startedAt: null, finishedAt: d(5000) }, { startedAt: d(1000), finishedAt: d(2000) }],
      [{ data: JSON.stringify({ executor: "server", ms: 30_500 }) }, { data: JSON.stringify({ mediaId: "a" }) }, { data: null }],
    );
    expect(w).toEqual({ editorExports: 3, editorSeconds: 60, serverClips: 1, serverClipSeconds: 31, deviceClips: 2 });
    expect(l.serverSeconds(w)).toBe(91);
    expect(l.deviceClipShare(w)).toBe(67);
    expect(l.sumWeek([], [])).toEqual(l.NO_WEEK);
    expect(l.deviceClipShare(l.NO_WEEK)).toBeNull();
  });
  test("the words stay plain", () => {
    expect(l.workText(0)).toBe("none");
    expect(l.workText(40)).toBe("under a minute");
    expect(l.workText(12 * 60 + 10)).toBe("12 min");
    expect(l.workText(3 * 3600)).toBe("3 h");
    expect(l.workText(3 * 3600 + 10 * 60)).toBe("3 h 10 min");
    expect(l.againstBefore(0, 0)).toBe("none the week before either");
    expect(l.againstBefore(4, 4)).toBe("the same as the week before");
    expect(l.againstBefore(3, 14)).toBe("down from 14 the week before");
    expect(l.againstBefore(9, 2)).toBe("up from 2 the week before");
  });
  test("the reader only reads, is bounded, and never stops the admin page from opening", () => {
    const src = read("lib/render/load.ts");
    expect(src).toContain('import "server-only";');
    expect(src).toContain('where: { status: "done", finishedAt: range }');
    expect(src).toContain('where: { type: "render_rendered", at: range }');
    expect(src).toContain("take: LOAD_ROWS");
    expect(src).toContain("return null;");
    expect(src).not.toMatch(/\.(create|update|updateMany|delete|deleteMany|upsert)\(/);
    const page = read("app/admin/(panel)/platforms/page.tsx");
    expect(page).toContain("<DeviceRenderCard initial={rendering} load={load} />");
    const card = read("components/admin/DeviceRenderCard.tsx");
    expect(card).toContain('data-testid="device-render-load"');
    expect(card).toContain("Editor exports made on a device aren't counted");
  });
});
