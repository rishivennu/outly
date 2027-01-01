// R1634: loaded with `node --import` in front of `next start` (scripts/render-start.sh). It makes the server hold one
// shared copy of Next's client reference lists instead of a private one per route.
//
// `next build` writes a list of every client component (about 176 KB) for each route, data-only API routes included.
// Next reads each list on the route's first request by running it in a new VM context and keeps both for good: about
// 1.2 MB of memory per route used. On the 512 MB instance that was most of the climb from 216 MB to 460 MB in a day.
// The lists are plain JSON behind a fixed prefix and most are copies of each other, so they are parsed as data and the
// equal parts are shared. Next deep-freezes what it caches, so a shared part can never be changed by one route.
//
// Anything that is not exactly such a list goes to Node's own runInNewContext, unchanged.
// Rollback: set SLIM_MANIFESTS=off on the service and redeploy.
import { createHash } from "node:crypto";
import vm from "node:vm";

const LIST = /^globalThis\.__RSC_MANIFEST=\(globalThis\.__RSC_MANIFEST\|\|\{\}\);globalThis\.__RSC_MANIFEST\[("(?:[^"\\]|\\.)*")\]=(\{[\s\S]*\});?\s*$/;
const isObject = (v) => v !== null && typeof v === "object";
/** A short name for a big part, so the pool does not hold its text as well. */
const digest = (s) => createHash("sha256").update(s).digest("base64");

/** Reads client reference lists and shares their equal parts. `read` answers null for anything that is not one. */
export function listReader() {
  const pool = new Map();
  const shared = (key, value) => {
    const have = pool.get(key);
    if (have !== undefined) return have;
    pool.set(key, value);
    return value;
  };
  return {
    size: () => pool.size,
    read(code) {
      const m = typeof code === "string" ? LIST.exec(code) : null;
      if (!m) return null;
      let route, list;
      try {
        route = JSON.parse(m[1]);
        list = JSON.parse(m[2]);
      } catch {
        return null;
      }
      for (const name of Object.keys(list)) {
        const part = list[name];
        if (!isObject(part)) continue;
        for (const k of Object.keys(part)) if (isObject(part[k])) part[k] = shared(JSON.stringify(part[k]), part[k]);
        list[name] = shared(digest(JSON.stringify(part)), part);
      }
      return { route, list };
    },
  };
}

/** Puts the reader in front of `target.runInNewContext`. Returns a function that takes it out again. */
export function install(target = vm) {
  const original = target.runInNewContext;
  const reader = listReader();
  target.runInNewContext = function (code, context, ...rest) {
    const got = isObject(context) ? reader.read(code) : null;
    if (!got) return original.call(this, code, context, ...rest);
    context.__RSC_MANIFEST = { ...context.__RSC_MANIFEST, [got.route]: got.list };
    return got.list;
  };
  return () => { target.runInNewContext = original; };
}

if (process.env.SLIM_MANIFESTS !== "off") install();
