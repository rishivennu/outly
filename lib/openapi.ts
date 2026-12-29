import { z } from "zod";
import { ERROR_CODES, PLATFORMS, withoutPlatforms } from "./domain";
import { POST_STATUSES } from "./api-v1-core";
import { POST_FORMATS } from "./formats";
import { WEBHOOK_EVENTS, type WebhookEvent } from "./webhook-events";
import * as S from "./api-v1-schemas";

/*
 * R1433: the OpenAPI 3.1 description of /api/v1, served at /api/v1/openapi.json. Query and body schemas come from
 * lib/api-v1-schemas.ts (the ones the routes parse with), answers are written out by hand to match lib/api-v1-core.ts.
 * tests/round-1433-openapi.test.ts fails when a route, method, status, body field or answer field is missing here.
 */

type Json = Record<string, unknown>;

function schemaOf(s: z.ZodType): Json {
  const { $schema: _drop, ...rest } = z.toJSONSchema(s, { unrepresentable: "any", io: "input" }) as Json;
  void _drop;
  return rest;
}

/** A zod object as query parameters, one per field. */
function queryParams(s: z.ZodObject): Json[] {
  const js = schemaOf(s) as { properties?: Record<string, Json>; required?: string[] };
  return Object.entries(js.properties ?? {}).map(([name, schema]) => ({ name, in: "query", required: (js.required ?? []).includes(name) && !("default" in schema), schema }));
}

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const str = { type: "string" };
const nstr = { type: ["string", "null"] };
const time = { type: "string", format: "date-time" };
const ntime = { type: ["string", "null"], format: "date-time" };
const nint = { type: ["integer", "null"] };
const nnum = { type: ["number", "null"] };
const obj = (properties: Json, required = Object.keys(properties)) => ({ type: "object", properties, required });
const data = (schema: Json, extra: Json = {}) => ({ type: "object", properties: { data: schema, ...extra }, required: ["data"] });

const ERROR_TEXT: Record<number, string> = {
  400: "The request didn't pass validation, or a field is wrong.",
  401: "No API key, or the key isn't valid.",
  402: "The plan doesn't include the API. Limits on file size and storage answer 413.",
  403: "role or forbidden: the key's team role doesn't allow this. platform_off: a target is on a platform that is switched off on Outlly right now (nothing was saved or booked).",
  404: "Not found, or not reachable with this key.",
  405: "This path takes another method.",
  409: "The current state doesn't allow it (see error.code).",
  410: "The upload expired.",
  411: "Content-Length is missing.",
  413: "too_large: the JSON body is over 256 KB. use_uploads: the file is over the one-call limit. file_too_big, quota_monthly, quota_storage: over the plan's file size, monthly uploads or the storage left. storage_full: an upload sent more bytes than it said at the start.",
  415: "Not a file type Outlly takes, or the content doesn't match the type.",
  422: "The Idempotency-Key was used for another request, or the upload arrived incomplete.",
  429: "Too many requests. Wait for Retry-After seconds.",
  500: "internal: something went wrong on Outlly's side. queue_failed: a post being queued hit an error after it was booked and is a draft now.",
  504: "upload_timeout: the file took more than 60 seconds to store and wasn't kept. Send it again.",
  503: "maintenance, or a platform or storage call that can be retried, queue_busy (the queue was too busy to hold a slot, the post is left as it was) or uploads_busy (too many one-call uploads at once). Wait for Retry-After seconds.",
};
const errorResponse = (status: number) => ({ description: ERROR_TEXT[status] ?? "Error.", content: { "application/json": { schema: ref("Error") } } });
/** Every call with a key can get these. */
const COMMON = [401, 402, 403, 429, 500, 503];

type Op = { summary: string; description?: string; ok: [number, Json | null]; errors?: number[]; query?: z.ZodObject; body?: Json; params?: string[]; security?: false; extraOk?: [number, string][] };

function op(o: Op): Json {
  const [okStatus, okSchema] = o.ok;
  const responses: Json = {
    [okStatus]: okSchema ? { description: "OK", content: { "application/json": { schema: okSchema } } } : { description: "OK" },
  };
  for (const [s, d] of o.extraOk ?? []) responses[s] = { description: d };
  for (const s of [...new Set([...(o.errors ?? []), ...(o.security === false ? [] : COMMON)])].sort()) responses[s] = errorResponse(s);
  const parameters = [...(o.params ?? []).map((name) => ({ name, in: "path", required: true, schema: str })), ...(o.query ? queryParams(o.query) : [])];
  return {
    summary: o.summary,
    ...(o.description ? { description: o.description } : {}),
    ...(o.security === false ? { security: [] } : {}),
    ...(parameters.length ? { parameters } : {}),
    ...(o.body ? { requestBody: { required: true, content: o.body } } : {}),
    responses,
  };
}
const jsonBody = (s: z.ZodType) => ({ "application/json": { schema: schemaOf(s) } });
const IDEM = { name: "Idempotency-Key", in: "header", required: false, schema: { type: "string", pattern: "^[A-Za-z0-9_-]{1,64}$" } };
const withIdem = (o: Json) => ({ ...o, parameters: [...((o.parameters as Json[]) ?? []), IDEM] });

const MB = S.SMALL_UPLOAD_BYTES / (1024 * 1024);
const binary = { type: "string", contentMediaType: "application/octet-stream" };

const components = {
  securitySchemes: { apiKey: { type: "http", scheme: "bearer", description: "An API key from Settings > API, sent as Authorization: Bearer <key>." } },
  schemas: {
    Error: obj({ error: { type: "object", properties: { code: str, message: str }, required: ["code", "message"], additionalProperties: true } }),
    Account: obj({
      id: str,
      platform: { enum: [...PLATFORMS] },
      username: str,
      displayName: nstr,
      avatar: nstr,
      status: { enum: ["connected", "needs_reconnect"] },
      practice: { type: "boolean" },
      connectedAt: time,
    }),
    LibraryFile: obj({
      id: str,
      name: str,
      kind: { enum: ["image", "video", "document"] },
      bytes: { type: "integer" },
      duration: nnum,
      width: nint,
      height: nint,
      pages: { ...nint, description: "Pages in a PDF document; null for a photo or a video." },
      createdAt: time,
      thumbnailUrl: nstr,
      uses: { type: "integer" },
    }),
    Media: obj({
      id: str,
      name: str,
      kind: { enum: ["image", "video", "document"], description: "document: a PDF for a LinkedIn document post." },
      mimeType: str,
      bytes: { type: "integer" },
      status: { enum: ["uploading", "processing", "ready", "failed"], description: "A file goes in a post once it is ready." },
      duration: nnum,
      width: nint,
      height: nint,
      pages: { ...nint, description: "Pages in a PDF document; null for a photo or a video." },
      createdAt: time,
      inTrash: { type: "boolean", description: "The file is in Trash. It can be restored in Outlly until Trash is emptied." },
    }),
    Upload: {
      type: "object",
      description: "Where to send the bytes. mode put: one PUT of the whole file to url with headers. mode multipart: ask for part URLs, PUT each part, then complete.",
      properties: {
        id: str,
        mediaId: str,
        size: { type: "integer" },
        contentType: str,
        mode: { enum: ["put", "multipart"] },
        url: { ...str, description: "mode put: the presigned URL." },
        method: { const: "PUT" },
        headers: { type: "object", additionalProperties: str },
        urlExpiresAt: { ...time, description: "mode put: when url stops working." },
        uploadId: { ...str, description: "mode multipart: send it to parts." },
        partSize: { type: "integer", description: "mode multipart: bytes in every part but the last." },
        parts: { type: "integer", description: "mode multipart: how many parts." },
        urlTtlSeconds: { type: "integer" },
        expiresAt: { ...time, description: "After this an unfinished upload is cancelled and its space freed." },
      },
      required: ["id", "mediaId", "size", "contentType", "mode", "expiresAt"],
    },
    Target: obj({
      id: str,
      platform: { enum: [...PLATFORMS] },
      accountId: nstr,
      status: str,
      title: nstr,
      caption: nstr,
      description: nstr,
      hashtags: nstr,
      firstComment: nstr,
      thread: { type: "array", items: { type: "string" }, description: "Threads only: the replies after the first reply, in order ([] for none)." },
      options: { type: ["object", "null"], additionalProperties: true, description: `Only the choices that differ from the platform's defaults ({} when none); null for a platform without options. ${S.OPTIONS_HELP}` },
      url: nstr,
      platformPostId: nstr,
      publishedAt: ntime,
      errorCode: {
        type: ["string", "null"],
        enum: [...ERROR_CODES, null],
        description: "Why this destination failed. PLATFORM_OFF: the platform is switched off on Outlly, nothing was sent. TOO_LONG: the words could not be cut to fit the platform's limit as it counts them, nothing was sent. OUT_OF_CREDITS: the platform refused the call because the API credits it is sent with ran out (X answers 402); send it again once they are back. MISSED_SLOT: the post could not start until long after its time, so it was held back, nothing was sent; pick a new time or send it now.",
      },
      errorMessage: nstr,
    }),
    Post: obj({
      id: str,
      status: { enum: [...POST_STATUSES] },
      format: { enum: [...POST_FORMATS], description: "A text post has no file: mediaId is null and items is empty." },
      title: nstr,
      mediaId: nstr,
      items: { type: "array", items: obj({ mediaId: str, altText: nstr }) },
      scheduledAt: ntime,
      publishedAt: ntime,
      createdAt: time,
      updatedAt: time,
      targets: { type: "array", items: ref("Target") },
    }),
    QueueBooking: { ...obj({ at: time, timezone: str }), description: 'With "schedule": "queue": the slot Outlly booked and held, and the queue\'s time zone.' },
    QueueSlot: { type: "object", properties: { at: ntime, reason: nstr }, required: ["at", "reason"], additionalProperties: true },
    AccountEvent: obj({
      account: obj({ id: str, platform: { enum: [...PLATFORMS] }, username: str, displayName: nstr, status: str }),
      cause: str,
      reason: { ...str, description: "Plain words a person can read." },
    }),
  },
};

const page = (item: Json) => ({ type: "object", properties: { data: { type: "array", items: item }, nextCursor: nstr }, required: ["data", "nextCursor"] });

const paths: Record<string, Json> = {
  "/accounts": { get: op({ summary: "List connected accounts", ok: [200, data({ type: "array", items: ref("Account") })] }) },
  "/media": {
    get: op({ summary: "List library files", query: S.mediaListQuery, ok: [200, page(ref("LibraryFile"))], errors: [400] }),
    post: withIdem(
      op({
        summary: `Upload a file of up to ${MB} MB in one request`,
        description: "The body is the file (video/mp4, video/quicktime, image/jpeg or application/pdf, with ?name=), or multipart/form-data with the file in a field named file. Photos and PDFs are ready at once, videos go through processing first. A JPEG may be up to 4 MB. A PDF (a LinkedIn document, up to 8 MB in one call and 300 pages) is taken while document posts are open.",
        query: S.mediaUploadQuery,
        body: {
          "video/mp4": { schema: binary },
          "video/quicktime": { schema: binary },
          "image/jpeg": { schema: binary },
          "application/pdf": { schema: binary },
          "multipart/form-data": { schema: obj({ file: binary }) },
        },
        ok: [201, data(ref("Media"))],
        errors: [400, 409, 411, 413, 415, 422, 504],
      }),
    ),
  },
  "/media/{id}": {
    get: op({ summary: "Get one file (poll this until status is ready)", params: ["id"], ok: [200, data(ref("Media"))], errors: [404] }),
    delete: op({
      summary: "Move a file to Trash, or delete it for good with ?purge=1",
      params: ["id"],
      query: z.object({ purge: z.enum(["1"]).optional() }),
      ok: [200, data({ type: "object", additionalProperties: true })],
      errors: [404, 409],
    }),
  },
  "/media/uploads": {
    post: withIdem(op({ summary: "Start a large upload straight to storage", body: jsonBody(S.uploadCreateBody), ok: [201, data(ref("Upload"))], errors: [400, 409, 413, 415, 422] })),
  },
  "/media/uploads/{id}": {
    delete: op({ summary: "Cancel an unfinished upload", params: ["id"], ok: [200, data(obj({ id: str, status: str }))], errors: [404] }),
  },
  "/media/uploads/{id}/parts": {
    post: op({
      summary: "Presigned URLs for parts of a multipart upload",
      params: ["id"],
      body: jsonBody(S.uploadPartsBody),
      ok: [200, data({ type: "object", properties: { urls: { type: "object", additionalProperties: str }, uploaded: { type: "array", items: obj({ n: { type: "integer" }, size: { type: "integer" } }) }, partSize: { type: "integer" }, total: { type: "integer" }, urlTtlSeconds: { type: "integer" } }, required: ["urls", "partSize", "total", "urlTtlSeconds"] })],
      errors: [400, 404, 409, 410, 413],
    }),
  },
  "/media/uploads/{id}/complete": {
    post: op({ summary: "Finish an upload: checks the file and starts processing", params: ["id"], body: jsonBody(S.uploadCompleteBody), ok: [200, data(ref("Media"))], errors: [400, 404, 409, 410, 413, 415, 422] }),
  },
  "/posts": {
    get: op({ summary: "List posts", query: S.postListQuery, ok: [200, page(ref("Post"))], errors: [400] }),
    post: withIdem(
      op({
        summary: 'Create a draft, a post scheduled at scheduledAt, or one booked into the next queue slot with "schedule": "queue"',
        description: 'A text post is format "text" with no mediaId and no items, and a caption on every target.',
        body: jsonBody(S.postCreateBody),
        ok: [201, data(ref("Post"), { queue: ref("QueueBooking") })],
        errors: [400, 404, 409, 413, 422],
      }),
    ),
  },
  "/posts/{id}": {
    get: op({ summary: "Get one post", params: ["id"], ok: [200, data(ref("Post"))], errors: [404] }),
    patch: withIdem(
      op({
        summary: 'Book a draft, or move a booked post, to scheduledAt or into the next queue slot with "schedule": "queue", and/or change targets\' options',
        params: ["id"],
        body: jsonBody(S.postPatchBody),
        ok: [200, data(ref("Post"), { queue: ref("QueueBooking") })],
        errors: [400, 404, 409, 413, 422],
      }),
    ),
    delete: op({ summary: "Unschedule or stop a post", params: ["id"], ok: [200, data(ref("Post"), { stopped: { type: "integer" }, unscheduled: { type: "boolean" } })], errors: [404, 409] }),
  },
  "/queue/next": { get: op({ summary: "The next open queue time", query: S.queueNextQuery, ok: [200, data(ref("QueueSlot"))] }) },
  "/mcp": {
    post: op({ summary: "The Outlly MCP server (one JSON-RPC message per request)", body: { "application/json": { schema: { type: "object", additionalProperties: true } } }, ok: [200, { type: "object", additionalProperties: true }], extraOk: [[202, "A notification was accepted."]], errors: [400, 413] }),
    get: op({ summary: "Not used: the MCP endpoint takes POST only", ok: [405, ref("Error")] }),
    delete: op({ summary: "Not used: the MCP endpoint takes POST only", ok: [405, ref("Error")] }),
  },
  "/openapi.json": { get: op({ summary: "This document", security: false, ok: [200, { type: "object" }] }) },
};

const EVENT_TEXT: Record<WebhookEvent, string> = {
  "post.published": "A post finished sending and is live on at least one platform.",
  "post.failed": "A post finished sending and at least one platform failed.",
  "post.scheduled": "A post was booked for a time.",
  "account.disconnected": "A connected account needs reconnecting: the platform stopped accepting Outlly's access.",
  "account.connected": "An account was connected for the first time, or again.",
};

function webhooks(): Json {
  const out: Json = {};
  for (const ev of WEBHOOK_EVENTS) {
    const body = ev.startsWith("account.") ? ref("AccountEvent") : obj({ post: ref("Post") });
    out[ev] = {
      post: {
        summary: EVENT_TEXT[ev],
        requestBody: { content: { "application/json": { schema: obj({ id: str, event: { const: ev }, createdAt: time, data: body }) } } },
        responses: { "200": { description: "Any 2xx answer marks it delivered." } },
      },
    };
  }
  return out;
}

/** `off`: the platforms switched off on Outlly right now (lib/social/switch.ts), left out of every platform list so the document never offers a value the API refuses. */
export function openApiDocument(serverUrl: string, off: readonly string[] = []): Json {
  return withoutPlatforms({
    openapi: "3.1.0",
    info: { title: "Outlly API", version: "1", description: "Drafts, scheduled posts, media and accounts. Plain JSON, a key in the Authorization header. Guide: docs/api.md." },
    servers: [{ url: `${serverUrl.replace(/\/$/, "")}/api/v1` }],
    security: [{ apiKey: [] }],
    paths,
    webhooks: webhooks(),
    components,
  }, off) as Json;
}
