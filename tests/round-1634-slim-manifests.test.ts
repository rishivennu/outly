// R1634: one shared copy of Next's per-route client lists (scripts/slim-manifests.mjs).
import { beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import realVm from "node:vm";

process.env.SLIM_MANIFESTS = "off"; // importing it here must not touch this process's own vm
let mod: { listReader: () => { read: (code: unknown) => { route: string; list: Record<string, any> } | null; size: () => number }; install: (target?: unknown) => () => void };
const before = realVm.runInNewContext;
beforeAll(async () => { mod = (await import("../scripts/slim-manifests.mjs" as string)) as typeof mod; });

const body = (over: Record<string, unknown> = {}) => ({
  moduleLoading: { prefix: "/_next/" },
  ssrModuleMapping: { "928": { "*": { id: "22369", name: "*", chunks: [], async: false } } },
  clientModules: { "/app/a.tsx": { id: 1, name: "*", chunks: ["1", "static/1.js"], async: false }, "/app/b \"q\".tsx": { id: 2, name: "*", chunks: [], async: false } },
  entryCSSFiles: { "/app/layout": [{ inlined: false, path: "static/css/a.css" }] },
  ...over,
});
const file = (route: string, b: unknown) => `globalThis.__RSC_MANIFEST=(globalThis.__RSC_MANIFEST||{});globalThis.__RSC_MANIFEST[${JSON.stringify(route)}]=${JSON.stringify(b)}`;

describe("R1634 shared client lists", () => {
  test("reads a list exactly as Next's own evaluation does", () => {
    for (const route of ["/api/health/route", "/(studio)/inbox/[id]/page", "/odd \"name\"/page"]) {
      const ctx: any = {};
      before(file(route, body()), ctx);
      const got = mod.listReader().read(file(route, body()))!;
      expect(got.route).toBe(route);
      expect(JSON.stringify({ [got.route]: got.list })).toBe(JSON.stringify(ctx.__RSC_MANIFEST));
    }
  });

  test("equal parts are the same object, different parts are not", () => {
    const r = mod.listReader();
    const a = r.read(file("/a/route", body()))!.list, b = r.read(file("/b/route", body()))!.list;
    const c = r.read(file("/c/page", body({ entryCSSFiles: { "/app/c": [] } })))!.list;
    expect(a).not.toBe(b);
    expect(a.clientModules).toBe(b.clientModules);
    expect(a.clientModules).toBe(c.clientModules);
    expect(a.entryCSSFiles).not.toBe(c.entryCSSFiles);
    expect(Object.keys(c.entryCSSFiles)).toEqual(["/app/c"]);
  });

  test("anything else goes to the original, untouched", () => {
    const seen: unknown[][] = [];
    const target = { runInNewContext: (...args: unknown[]) => { seen.push(args); return "original"; } };
    const undo = mod.install(target);
    for (const code of ["1 + 1", "", file("/a/route", body()) + ";evil()", "globalThis.__RSC_MANIFEST=(globalThis.__RSC_MANIFEST||{});globalThis.__RSC_MANIFEST[\"/a\"]={bad json}"])
      expect(target.runInNewContext(code, {}, { timeout: 5 }) as string).toBe("original");
    expect(seen.length).toBe(4);
    expect(seen[0]).toEqual(["1 + 1", {}, { timeout: 5 }]);
    const ctx: any = { __RSC_MANIFEST: { "/kept": 1 } };
    target.runInNewContext(file("/a/route", body()), ctx);
    expect(seen.length).toBe(4);
    expect(Object.keys(ctx.__RSC_MANIFEST)).toEqual(["/kept", "/a/route"]);
    undo();
    target.runInNewContext(file("/a/route", body()), {});
    expect(seen.length).toBe(5);
  });

  test("off means off, and the live server loads it next to the origin lock", () => {
    expect(realVm.runInNewContext).toBe(before);
    const sh = readFileSync("scripts/render-start.sh", "utf8");
    expect(sh).toContain("--import ./scripts/origin-lock.mjs --import ./scripts/slim-manifests.mjs node_modules/next/dist/bin/next start");
  });
});
