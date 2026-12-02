/**
 * R1350: Web Push after the Render move. The Vercel VAPID pair could not be exported (the private half was
 * "Sensitive"), so the server now signs with the pair kept in Settings and every subscription made before
 * 2 Dec 2026 is for a key it no longer has. The server side already drops such rows on the first send
 * (webpush.ts post(): "gone"). This round makes the browser side recover on its own: with permission still
 * granted, a device that is on subscribes again with the new key instead of silently going dark until
 * someone finds Settings > Notifications.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";

const read = (p: string) => fs.readFileSync(path.join(import.meta.dir, "..", p), "utf8");
const b64u = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

const OLD_KEY = b64u(new Uint8Array(65).fill(1));
const NEW_KEY = b64u(new Uint8Array(65).fill(2));

type FakeSub = { endpoint: string; options: { applicationServerKey: ArrayBuffer }; unsubscribe: () => Promise<boolean>; toJSON: () => unknown; unsubscribed: boolean };
const fakeSub = (endpoint: string, key: Uint8Array): FakeSub => {
  const s: FakeSub = {
    endpoint,
    options: { applicationServerKey: key.buffer.slice(key.byteOffset, key.byteOffset + key.byteLength) as ArrayBuffer },
    unsubscribed: false,
    unsubscribe: async () => ((s.unsubscribed = true), true),
    toJSON: () => ({ endpoint, keys: { p256dh: "p", auth: "a" } }),
  };
  return s;
};

/** One browser: a registration whose pushManager holds `current`, and subscribe() records the key it was given. */
function browser(current: FakeSub | null) {
  const state = { current, subscribedWith: [] as string[], fetches: [] as { url: string; body: Record<string, unknown> }[] };
  const pushManager = {
    getSubscription: async () => state.current,
    subscribe: async (o: { applicationServerKey: Uint8Array }) => {
      state.subscribedWith.push(b64u(o.applicationServerKey));
      state.current = fakeSub(`https://push.example/${state.subscribedWith.length}`, o.applicationServerKey);
      return state.current;
    },
  };
  const reg = { pushManager };
  const nav = { serviceWorker: { getRegistration: async () => reg, register: async () => reg, ready: Promise.resolve(reg) }, userAgent: "test", platform: "Win32", maxTouchPoints: 0, standalone: false };
  Object.defineProperty(globalThis, "navigator", { value: nav, configurable: true, writable: true });
  return state;
}

const saved: Record<string, PropertyDescriptor | undefined> = {};
beforeAll(() => {
  for (const k of ["navigator", "window", "Notification", "PushManager", "isSecureContext", "fetch", "localStorage"]) saved[k] = Object.getOwnPropertyDescriptor(globalThis, k);
  Object.defineProperty(globalThis, "window", { value: globalThis, configurable: true, writable: true });
  Object.defineProperty(globalThis, "Notification", { value: { permission: "granted" }, configurable: true, writable: true });
  Object.defineProperty(globalThis, "PushManager", { value: function PushManager() {}, configurable: true, writable: true });
  Object.defineProperty(globalThis, "isSecureContext", { value: true, configurable: true, writable: true });
  (globalThis as unknown as { matchMedia: (q: string) => { matches: boolean } }).matchMedia = () => ({ matches: false });
  const store = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", { value: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) }, configurable: true, writable: true });
});
afterAll(() => {
  for (const [k, d] of Object.entries(saved)) {
    if (d) Object.defineProperty(globalThis, k, d);
    else delete (globalThis as Record<string, unknown>)[k];
  }
  delete (globalThis as Record<string, unknown>).matchMedia;
});

/** The devices route as the browser sees it: 409 vapid_changed unless the key sent is the server's. */
function server(serverKey: string, log: { url: string; body: Record<string, unknown> }[]) {
  const f = async (url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    log.push({ url, body });
    if (body.key !== serverKey) return new Response(JSON.stringify({ error: "Notifications need to be turned on again on this device.", code: "vapid_changed", publicKey: serverKey }), { status: 409, headers: { "content-type": "application/json" } });
    return new Response(JSON.stringify({ id: "d1", devices: [{ id: "d1", current: true, status: "active" }] }), { status: 200, headers: { "content-type": "application/json" } });
  };
  Object.defineProperty(globalThis, "fetch", { value: f, configurable: true, writable: true });
}

describe("R1350 user devices: lib/client/push.ts", () => {
  test("syncHere: a subscription made for the old key is replaced by one for the server's key and saved (no permission prompt)", async () => {
    const { syncHere } = await import("../lib/client/push");
    const b = browser(fakeSub("https://push.example/old", new Uint8Array(65).fill(1)));
    server(NEW_KEY, b.fetches);
    const devices = await syncHere(NEW_KEY);
    expect(b.subscribedWith).toEqual([NEW_KEY]);
    expect(b.current?.endpoint).toBe("https://push.example/1");
    expect(devices?.[0]).toMatchObject({ id: "d1", current: true });
    expect(b.fetches).toHaveLength(1);
    expect(b.fetches[0].body).toMatchObject({ key: NEW_KEY, sub: { endpoint: "https://push.example/1" } });
  });

  test("syncHere: same key, the server changed it since the page was rendered: the 409 names the new key and the browser follows it", async () => {
    const { syncHere } = await import("../lib/client/push");
    const b = browser(fakeSub("https://push.example/old", new Uint8Array(65).fill(1)));
    server(NEW_KEY, b.fetches);
    const devices = await syncHere(OLD_KEY);
    expect(b.fetches.map((f) => f.body.key)).toEqual([OLD_KEY, NEW_KEY]);
    expect(b.subscribedWith).toEqual([NEW_KEY]);
    expect(devices?.[0]).toMatchObject({ id: "d1" });
  });

  test("syncHere: the key matches: one save, nothing re-subscribed", async () => {
    const { syncHere } = await import("../lib/client/push");
    const b = browser(fakeSub("https://push.example/cur", new Uint8Array(65).fill(2)));
    server(NEW_KEY, b.fetches);
    await syncHere(NEW_KEY);
    expect(b.subscribedWith).toEqual([]);
    expect(b.fetches).toHaveLength(1);
  });

  test("resubscribe: without permission it does nothing; vapidChangedKey reads only a vapid_changed ApiError", async () => {
    const { resubscribe, vapidChangedKey } = await import("../lib/client/push");
    const { ApiError } = await import("../lib/client/api");
    (globalThis as unknown as { Notification: { permission: string } }).Notification.permission = "denied";
    const b = browser(fakeSub("https://push.example/old", new Uint8Array(65).fill(1)));
    expect(await resubscribe(NEW_KEY)).toBeNull();
    expect(b.subscribedWith).toEqual([]);
    (globalThis as unknown as { Notification: { permission: string } }).Notification.permission = "granted";
    expect(vapidChangedKey(new ApiError(409, "x", "vapid_changed", { publicKey: NEW_KEY }))).toBe(NEW_KEY);
    expect(vapidChangedKey(new ApiError(409, "x", "other", { publicKey: NEW_KEY }))).toBeUndefined();
    expect(vapidChangedKey(new Error("x"))).toBeUndefined();
  });

  test("the old behaviour (unsubscribe and return null) is gone from syncHere", () => {
    const s = read("lib/client/push.ts");
    expect(s).toContain("if (!sameKey(sub, publicKey)) return resubscribe(publicKey);");
    expect(s).not.toContain("await sub.unsubscribe().catch(() => {});\n    return null;");
  });
});

describe("R1350 the daily refresh (PushBridge) and the admin devices", () => {
  test("PushBridge: a 409 vapid_changed from the daily save re-subscribes with the named key and only then marks the day done", () => {
    const s = read("components/shell/PushBridge.tsx");
    expect(s).toContain('import { SEEN_KEY, currentSub, installedNow, permission, resubscribe } from "@/lib/client/push";');
    expect(s).toContain("if (r?.status === 409) {");
    expect(s).toContain('if (j?.code === "vapid_changed" && typeof j.publicKey === "string") ok = !!(await resubscribe(j.publicKey).catch(() => null));');
    expect(s).toContain("if (ok) try { localStorage.setItem(SEEN_KEY, String(Date.now())); } catch {}");
  });

  test("syncAdminPush: old key in the browser, or 409 from the server: subscribe again with the server's key", async () => {
    const { syncAdminPush, setAdminPushFlag } = await import("../lib/client/admin-push");
    setAdminPushFlag(true);
    // Browser holds the old key: re-subscribed before any request.
    let b = browser(fakeSub("https://push.example/old", new Uint8Array(65).fill(1)));
    server(NEW_KEY, b.fetches);
    expect(await syncAdminPush(NEW_KEY)).toBe(true);
    expect(b.subscribedWith).toEqual([NEW_KEY]);
    expect(b.fetches.map((f) => f.body.key)).toEqual([NEW_KEY]);
    // Browser and page agree on the old key, the server moved on: follow the 409.
    b = browser(fakeSub("https://push.example/old", new Uint8Array(65).fill(1)));
    server(NEW_KEY, b.fetches);
    expect(await syncAdminPush(OLD_KEY)).toBe(true);
    expect(b.fetches.map((f) => f.body.key)).toEqual([OLD_KEY, NEW_KEY]);
    expect(b.subscribedWith).toEqual([NEW_KEY]);
    // Everything matches: one save.
    b = browser(fakeSub("https://push.example/cur", new Uint8Array(65).fill(2)));
    server(NEW_KEY, b.fetches);
    expect(await syncAdminPush(NEW_KEY)).toBe(true);
    expect(b.subscribedWith).toEqual([]);
    expect(b.fetches).toHaveLength(1);
    // Never opted in on this browser: nothing happens.
    setAdminPushFlag(false);
    b = browser(fakeSub("https://push.example/old", new Uint8Array(65).fill(1)));
    server(NEW_KEY, b.fetches);
    expect(await syncAdminPush(NEW_KEY)).toBe(false);
    expect(b.fetches).toHaveLength(0);
  });

  test("one shared subscription, two replacers at once: the lock makes it one subscribe, and both tables get the same new endpoint", async () => {
    const { resubscribe, SEEN_KEY } = await import("../lib/client/push");
    const { syncAdminPush, setAdminPushFlag } = await import("../lib/client/admin-push");
    setAdminPushFlag(true);
    localStorage.setItem(SEEN_KEY, String(Date.now()));
    const b = browser(fakeSub("https://push.example/old", new Uint8Array(65).fill(1)));
    server(NEW_KEY, b.fetches);
    // PushBridge's timer (user row) and the admin page's sync fire together, both holding the old key.
    const [devices, admin] = await Promise.all([resubscribe(NEW_KEY), syncAdminPush(OLD_KEY)]);
    expect(devices?.[0]).toMatchObject({ id: "d1" });
    expect(admin).toBe(true);
    expect(b.subscribedWith).toEqual([NEW_KEY]);
    expect(b.current?.unsubscribed).toBe(false);
    const saves = b.fetches.filter((f) => f.body.key === NEW_KEY);
    expect(saves.map((f) => f.url).sort()).toEqual(["/api/admin/health/devices", "/api/settings/notifications/devices"]);
    for (const f of saves) expect(f.body).toMatchObject({ sub: { endpoint: "https://push.example/1" } });
    // The admin replacement cleared the daily stamp, so PushBridge saves the user row again on the next load.
    expect(localStorage.getItem(SEEN_KEY)).toBeNull();
    setAdminPushFlag(false);
  });

  test("the server side already drops rows signed for a key it no longer has, and both device routes answer 409 vapid_changed with the current key", () => {
    expect(read("lib/push/webpush.ts")).toContain('if (sub.vapidKey !== v.publicKey) return { outcome: "gone", status: null };');
    for (const p of ["app/api/settings/notifications/devices/route.ts", "app/api/admin/health/devices/route.ts"]) {
      const s = read(p);
      expect(s).toContain('"vapid_changed", { publicKey: v.publicKey }');
    }
    // Render has no VAPID_* env (the Vercel private half was Sensitive), so the Settings pair is the one in use.
    expect(read("lib/push/vapid.ts")).toContain("if (env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY) {");
  });
});
