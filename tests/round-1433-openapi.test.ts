/**
 * R1433: the OpenAPI file can't drift from the routes. Every /api/v1 route and method is in it (and nothing else),
 * every status a route or the upload code it calls can answer is listed, every field a route parses is in the
 * request schema, and the answers carry exactly the fields the code sends.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { openApiDocument } from "../lib/openapi";
import * as S from "../lib/api-v1-schemas";
import { apiMedia, apiPost } from "../lib/api-v1-core";
import { apiUpload } from "../lib/api-v1-uploads";
import { WEBHOOK_EVENTS } from "../lib/webhook-events";
import { GET as openapiRoute } from "../app/api/v1/openapi.json/route";
import { CREDENTIAL_PLATFORMS, ERROR_CODES, PLATFORMS } from "../lib/domain";
import { credentialPlatformOn, loadKeys } from "../lib/social/keys";

type Json = Record<string, any>;
const root = new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const src = (f: string) => readFileSync(join(root, f), "utf8");
const doc = openApiDocument("https://outlly.com") as Json;
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;

function routeFiles(dir = join(root, "app/api/v1")): string[] {
  return readdirSync(dir).flatMap((e) => {
    const p = join(dir, e);
    return statSync(p).isDirectory() ? routeFiles(p) : e === "route.ts" ? [relative(root, p).replace(/\\/g, "/")] : [];
  });
}
const docPath = (file: string) => file.replace(/^app\/api\/v1/, "").replace(/\/route\.ts$/, "").replace(/\[(\w+)\]/g, "{$1}") || "/";
const exported = (code: string) => METHODS.filter((m) => new RegExp(`export (const|async function|function) ${m}\\b`).test(code));
/** The part of a route file that is one method's handler. */
function methodSource(code: string, m: string) {
  const at = code.search(new RegExp(`export (const|async function|function) ${m}\\b`));
  // An apiRoute(...) handler ends at the first line that is only ");"; a plain function at the next export.
  const rest = code.slice(at + 1);
  const ends = [rest.search(/\n\);?\n/), rest.search(/\nexport /)].filter((i) => i >= 0);
  return code.slice(at, ends.length ? at + 1 + Math.min(...ends) : undefined);
}
const statusesIn = (code: string) => new Set([...code.matchAll(/(?:apiError|HttpError)\((\d{3})/g)].map((x) => Number(x[1])));

describe("GET /api/v1/openapi.json", () => {
  test("public, cacheable, OpenAPI 3.1, pointing at the API", async () => {
    const res = await openapiRoute();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("public");
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    const body = (await res.json()) as Json;
    expect(body.openapi).toBe("3.1.0");
    expect(body.servers[0].url).toMatch(/\/api\/v1$/);
    expect(body.paths["/openapi.json"].get.security).toEqual([]);
    expect(src("docs/api.md")).toContain("/api/v1/openapi.json");
  });
});

/** Every `enum` in a JSON tree, with where it is. */
function enumsIn(node: unknown, at = "", out: { at: string; values: unknown[] }[] = []) {
  if (Array.isArray(node)) node.forEach((x, i) => enumsIn(x, `${at}[${i}]`, out));
  else if (node && typeof node === "object")
    for (const [k, v] of Object.entries(node)) {
      if (k === "enum" && Array.isArray(v)) out.push({ at, values: v });
      else enumsIn(v, `${at}.${k}`, out);
    }
  return out;
}

describe("review2: the document never offers a value the API refuses", () => {
  test("with no platform switched off, every platform list holds all of PLATFORMS", () => {
    const lists = enumsIn(doc).filter((e) => e.values.includes("instagram"));
    expect(lists.length).toBeGreaterThanOrEqual(3);
    for (const e of lists) expect({ at: e.at, values: [...e.values].filter((v) => v !== null).sort() }).toEqual({ at: e.at, values: [...PLATFORMS].sort() });
  });
  test("platforms switched off are left out of every enum, the rest stay", () => {
    const lists = enumsIn(openApiDocument("https://outlly.com", ["bluesky", "telegram"]));
    const platformLists = lists.filter((e) => e.values.includes("instagram"));
    expect(platformLists.length).toBe(enumsIn(doc).filter((e) => e.values.includes("instagram")).length);
    for (const e of lists) expect({ at: e.at, off: e.values.filter((v) => v === "bluesky" || v === "telegram") }).toEqual({ at: e.at, off: [] });
    for (const e of platformLists) expect(e.values).toContain("youtube");
  });
  test("the route leaves out exactly the platforms switched off for everyone", async () => {
    await loadKeys();
    const off = CREDENTIAL_PLATFORMS.filter((p) => !credentialPlatformOn(p));
    const body = (await (await openapiRoute()).json()) as Json;
    for (const e of enumsIn(body).filter((x) => x.values.includes("instagram")))
      expect({ at: e.at, values: [...e.values].sort() }).toEqual({ at: e.at, values: PLATFORMS.filter((p) => !(off as readonly string[]).includes(p)).sort() });
  });
  test("errorCode is an enum made from ERROR_CODES, and both the document and docs/api.md name OUT_OF_CREDITS with PLATFORM_OFF and TOO_LONG", () => {
    const errorCode = doc.components.schemas.Target.properties.errorCode;
    expect(errorCode.enum).toEqual([...ERROR_CODES, null]);
    for (const c of ["PLATFORM_OFF", "TOO_LONG", "OUT_OF_CREDITS"]) expect(errorCode.description).toContain(`${c}:`);
    const api = src("docs/api.md");
    for (const c of ERROR_CODES) expect({ c, inDocs: api.includes(`\`${c}\``) }).toEqual({ c, inDocs: true });
    expect(api).toMatch(/`OUT_OF_CREDITS` means [^.]*\(X answers 402\)/);
  });
});

describe("routes and methods", () => {
  const files = routeFiles();
  test("every route file and exported method is described, and nothing that isn't there", () => {
    const fromCode = new Map(files.map((f) => [docPath(f), exported(src(f)).map((m) => m.toLowerCase()).sort()]));
    const fromDoc = new Map(Object.entries(doc.paths as Json).map(([p, ops]) => [p, Object.keys(ops).sort()]));
    expect(Object.fromEntries(fromDoc)).toEqual(Object.fromEntries(fromCode));
  });

  test("every status a route answers itself is listed for that method", () => {
    for (const f of files) {
      const code = src(f);
      for (const m of exported(code)) {
        const listed = Object.keys(doc.paths[docPath(f)][m.toLowerCase()].responses).map(Number);
        for (const s of statusesIn(methodSource(code, m))) expect({ route: `${m} ${docPath(f)}`, status: s, listed: listed.includes(s) }).toEqual({ route: `${m} ${docPath(f)}`, status: s, listed: true });
      }
    }
  });

  test("every status the upload code under a route can answer is listed for it", () => {
    const code = src("lib/media/upload-server.ts");
    const helpers = Object.fromEntries([...code.matchAll(/const (\w+) = \(\) => new HttpError\((\d{3})/g)].map((x) => [x[1], Number(x[2])]));
    const body = (fn: string) => {
      const at = code.indexOf(`export async function ${fn}(`);
      expect(at).toBeGreaterThan(-1);
      const end = code.indexOf("\nexport ", at + 1);
      return code.slice(at, end < 0 ? undefined : end);
    };
    const statuses = (fn: string) => {
      const b = body(fn);
      const out = statusesIn(b);
      for (const [h, s] of Object.entries(helpers)) if (new RegExp(`\\b${h}\\(\\)`).test(b)) out.add(s);
      if (/reserveUpload\(/.test(b)) out.add(413); // QuotaError: file_too_big, quota_monthly, quota_storage
      if (/ownedMedia\(/.test(b)) out.add(404);
      return out;
    };
    const uses: [string, string, string][] = [
      ["storeVideoStream", "/media", "post"],
      ["storeJpeg", "/media", "post"],
      ["startDirectUpload", "/media/uploads", "post"],
      ["signDirectParts", "/media/uploads/{id}/parts", "post"],
      ["completeDirectUpload", "/media/uploads/{id}/complete", "post"],
      ["abortDirectUpload", "/media/uploads/{id}", "delete"],
      ["assertMediaReady", "/posts", "post"],
    ];
    for (const [fn, path, m] of uses) {
      const listed = Object.keys(doc.paths[path][m].responses).map(Number);
      for (const s of statuses(fn)) expect({ fn, status: s, listed: listed.includes(s) }).toEqual({ fn, status: s, listed: true });
    }
    // assertApiDirect (lib/api-v1-uploads.ts) answers 409 no_direct on the large-upload routes
    expect(Object.keys(doc.paths["/media/uploads"].post.responses)).toContain("409");
    // the JSON routes answer 413 for a body over 256 KB (lib/api-v1-body.ts)
    for (const [p, m] of [["/posts", "post"], ["/media/uploads", "post"], ["/media/uploads/{id}/parts", "post"], ["/media/uploads/{id}/complete", "post"], ["/mcp", "post"]]) expect(Object.keys(doc.paths[p][m].responses)).toContain("413");
  });

  test("every error code a v1 path raises with 403, 413, 500, 503 or 504 is named for that status in the document and in docs/api.md", () => {
    const dirs = [...routeFiles(), "lib/api-v1.ts", "lib/api-v1-uploads.ts", "lib/api-v1-body.ts", "lib/media/upload-server.ts", "lib/slots-server.ts", "lib/social/switch.ts", "lib/posts/compose.ts"];
    const raised = new Set<string>();
    for (const f of dirs) {
      const code = src(f);
      for (const x of code.matchAll(/apiError\((\d{3}), "([a-z_]+)"/g)) raised.add(`${x[1]} ${x[2]}`);
      for (const x of code.matchAll(/HttpError\((\d{3}),[^;]*?"([A-Z_]+)"[,)]/g)) raised.add(`${x[1]} ${x[2]!.toLowerCase()}`);
    }
    raised.add("413 too_large"); // lib/api-v1-core.ts errorCode for a 413 with no code of its own
    const md = src("docs/api.md");
    const wanted = [...raised].filter((s) => /^(403|413|500|503|504) /.test(s)).sort();
    // R1436: the codes the merge brought together; a rename or a dropped one fails here
    for (const c of ["403 platform_off", "500 queue_failed", "503 queue_busy", "503 uploads_busy", "504 upload_timeout", "413 too_large"]) expect(wanted).toContain(c);
    for (const s of wanted) {
      const [status, code] = s.split(" ") as [string, string];
      const text = doc.paths["/posts"].post.responses[status]?.description ?? doc.paths["/media"].post.responses[status].description;
      expect({ s, inDocument: text.includes(code) }).toEqual({ s, inDocument: true });
      const row = md.split("\n").find((l) => l.startsWith(`| ${status} |`)) ?? "";
      expect({ s, inGuide: row.includes(`\`${code}\``) }).toEqual({ s, inGuide: true });
    }
  });

  test("no v1 route defines a schema of its own: they parse with lib/api-v1-schemas.ts, which the document is made from", () => {
    for (const f of files) expect({ f, zod: /from "zod"|\bz\.object\(/.test(src(f)) }).toEqual({ f, zod: false });
  });
});

describe("fields", () => {
  const bodyProps = (path: string, m: string) => Object.keys(doc.paths[path][m].requestBody.content["application/json"].schema.properties ?? {}).sort();
  const queryNames = (path: string, m: string) => (doc.paths[path][m].parameters ?? []).filter((p: Json) => p.in === "query").map((p: Json) => p.name).sort();

  test("every body field a route parses is in its request schema", () => {
    expect(bodyProps("/posts", "post")).toEqual(Object.keys(S.postCreateBody.shape).sort());
    expect(bodyProps("/posts/{id}", "patch")).toEqual(Object.keys(S.postPatchBody.shape).sort());
    expect(bodyProps("/media/uploads", "post")).toEqual(Object.keys(S.uploadCreateBody.shape).sort());
    expect(bodyProps("/media/uploads/{id}/parts", "post")).toEqual(Object.keys(S.uploadPartsBody.shape).sort());
    expect(bodyProps("/media/uploads/{id}/complete", "post")).toEqual(Object.keys(S.uploadCompleteBody.shape).sort());
    const target = doc.paths["/posts"].post.requestBody.content["application/json"].schema.properties.targets.items.properties;
    expect(Object.keys(target).sort()).toEqual(Object.keys(S.postCreateBody.shape.targets.element.shape).sort());
  });

  test("every query field a route parses is a parameter", () => {
    expect(queryNames("/posts", "get")).toEqual(Object.keys(S.postListQuery.shape).sort());
    expect(queryNames("/media", "get")).toEqual(Object.keys(S.mediaListQuery.shape).sort());
    expect(queryNames("/media", "post")).toEqual(Object.keys(S.mediaUploadQuery.shape).sort());
    expect(queryNames("/queue/next", "get")).toEqual(Object.keys(S.queueNextQuery.shape).sort());
  });

  const schema = (name: string) => doc.components.schemas[name] as Json;
  test("answers carry exactly the fields the document lists", () => {
    const now = new Date();
    const media = apiMedia({ id: "m1", originalFilename: "a.mp4", mimeType: "video/mp4", size: 1, sizeBytes: null, status: "ready", duration: 1, width: 1, height: 1, createdAt: now } as never);
    expect(Object.keys(media).sort()).toEqual(Object.keys(schema("Media").properties).sort());
    expect(schema("Media").properties.status.enum).toContain(media.status);
    const post = apiPost({ id: "p1", status: "draft", format: "video", title: null, mediaId: "m1", items: [], scheduledAt: null, publishedAt: null, createdAt: now, updatedAt: now, targets: [{ id: "t1", platform: "instagram", socialAccountId: null, platformStatus: "queued", title: null, caption: null, description: null, hashtags: null, firstComment: null, platformUrl: null, platformPostId: null, publishedAt: null, errorCode: null, errorMessage: null }] } as never);
    expect(Object.keys(post).sort()).toEqual(Object.keys(schema("Post").properties).sort());
    expect(Object.keys(post.targets[0]!).sort()).toEqual(Object.keys(schema("Target").properties).sort());
    const accounts = src("app/api/v1/accounts/route.ts").match(/return \{ (id: [^}]+) \}/)![1]!.split(",").map((s) => s.split(":")[0]!.trim()).sort();
    expect(accounts).toEqual(Object.keys(schema("Account").properties).sort());
    const library = src("app/api/v1/media/route.ts").match(/data: lib\.files\.map\(\(f\) => \(\{ ([^}]+) \}\)\)/)![1]!.split(",").map((s) => s.split(":")[0]!.trim()).sort();
    expect(library).toEqual(Object.keys(schema("LibraryFile").properties).sort());
  });

  test("both upload answers fit the Upload schema and never carry the storage key or session id", () => {
    const up = schema("Upload");
    const put = apiUpload({ mediaId: "m1", key: "videos/u/x.mp4", mode: "put", contentType: "video/mp4", uploadUrl: "https://bucket/x", chunkSize: 10, ttl: 900 } as never, 10);
    const multi = apiUpload({ mediaId: "m1", key: "videos/u/x.mp4", mode: "multipart", contentType: "video/mp4", uploadId: "u1", partSize: 5, chunkSize: 5, parts: 2, sessionId: "s1", expiresAt: Date.now(), ttl: 900 } as never, 10);
    for (const a of [put, multi]) {
      for (const k of Object.keys(a)) expect(Object.keys(up.properties)).toContain(k);
      for (const k of up.required) expect(Object.keys(a)).toContain(k);
      expect(JSON.stringify(a)).not.toMatch(/videos\/|sessionId|"s1"/);
    }
  });

  test("every webhook event is described, with the payload the code sends; the Settings card names each one", () => {
    expect(Object.keys(doc.webhooks).sort()).toEqual([...WEBHOOK_EVENTS].sort());
    const ev = schema("AccountEvent");
    expect(Object.keys(ev.properties).sort()).toEqual(["account", "cause", "reason"]);
    const code = src("lib/webhooks.ts");
    const sent = code.match(/const account = \{ ([^}]+) \}/)![1]!.split(",").map((s) => s.split(":")[0]!.trim()).sort();
    expect(sent).toEqual(Object.keys(ev.properties.account.properties).sort());
    expect(code).toMatch(/data: \{ account, cause: why\.cause, reason: why\.reason \}/);
    const card = src("components/settings/ApiCard.tsx");
    for (const e of WEBHOOK_EVENTS) expect(card).toContain(`"${e}": "`);
  });
});

describe("docs/api.md", () => {
  test("covers uploads, the account events and the OpenAPI file, in plain text with no em or en dashes", () => {
    const md = src("docs/api.md");
    for (const s of ["/media/uploads", "GET /media/{id}", "account.disconnected", "account.connected", "/api/v1/openapi.json", "media_not_ready", "Content-Length"]) expect(md).toContain(s);
    expect(md).not.toMatch(/[\u2013\u2014]/);
  });
});
