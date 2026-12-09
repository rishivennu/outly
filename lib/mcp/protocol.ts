/*
 * R1428: the Model Context Protocol wire rules the Outlly MCP endpoint (app/api/v1/mcp) follows. Pure on purpose, so
 * every rule is tested without a database. Written against the MCP specification revision 2026-07-28 (stateless:
 * every request carries its version in _meta and the MCP-Protocol-Version header), and dual-era: a client on
 * 2025-11-25 or 2025-06-18 still opens with initialize and is served without a session, as that revision allows.
 */

export const MODERN_VERSIONS = ["2026-07-28"] as const;
/** Newest first: an initialize asking for a version not listed here is answered with the first one. */
export const LEGACY_VERSIONS = ["2025-11-25", "2025-06-18"] as const;
export const SUPPORTED_VERSIONS: readonly string[] = [...MODERN_VERSIONS, ...LEGACY_VERSIONS];

export const SERVER_INFO = { name: "outlly", title: "Outlly", version: "1.0.0" };

export const META_VERSION = "io.modelcontextprotocol/protocolVersion";
export const META_CAPS = "io.modelcontextprotocol/clientCapabilities";
export const META_SERVER = "io.modelcontextprotocol/serverInfo";

/** JSON-RPC 2.0 codes, then the ones the MCP specification defines in its reserved -32020..-32099 range. */
export const RPC = {
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603,
  HEADER_MISMATCH: -32020,
  UNSUPPORTED_VERSION: -32022,
} as const;

/**
 * Refusals that happen before any method runs (no key, plan, rate limit, maintenance, a foreign Origin) keep their HTTP
 * status and carry a JSON-RPC error too. The spec asks new codes to stay outside the JSON-RPC reserved range
 * (-32768..-32000), so these are -31000 minus the HTTP status: 401 is -31401, 429 is -31429.
 */
export const httpErrorCode = (status: number) => -31000 - status;

/** No request body is read past this, whatever its Content-Length says. */
export const MAX_BODY_BYTES = 256 * 1024;
/** A refused body is only searched for its id when it is this small. */
const PEEK_MAX_CHARS = 64 * 1024;

export type RpcId = string | number;
export type RpcError = { code: number; message: string; data?: unknown };
export type Era = "modern" | "legacy";

export const rpcError = (id: RpcId | undefined, error: RpcError) => ({ jsonrpc: "2.0" as const, ...(id === undefined ? {} : { id }), error });
export const rpcResult = (id: RpcId, result: unknown) => ({ jsonrpc: "2.0" as const, id, result });

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const validId = (v: unknown): v is RpcId => typeof v === "string" || (typeof v === "number" && Number.isInteger(v));

export type Message =
  | { kind: "request"; id: RpcId; method: string; params: Record<string, unknown> }
  | { kind: "notification"; method: string }
  | { kind: "response" }
  | { kind: "invalid"; status: number; body: ReturnType<typeof rpcError> };

/** The id of a body that may be broken, so a refusal can still name the request it answers. */
export function peekId(raw: string): RpcId | undefined {
  if (raw.length > PEEK_MAX_CHARS) return undefined;
  try {
    const v = JSON.parse(raw) as unknown;
    return isObject(v) && validId(v.id) ? v.id : undefined;
  } catch {
    return undefined;
  }
}

/**
 * One POST body is one JSON-RPC message. Batches (a JSON array) were removed from MCP in 2025-06-18 and are not in
 * 2025-11-25 or 2026-07-28 either, so an array is an invalid request.
 */
export function parseMessage(raw: string): Message {
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return { kind: "invalid", status: 400, body: rpcError(undefined, { code: RPC.PARSE_ERROR, message: "The body isn't valid JSON." }) };
  }
  const bad = (message: string, id?: RpcId) => ({ kind: "invalid" as const, status: 400, body: rpcError(id, { code: RPC.INVALID_REQUEST, message }) });
  if (Array.isArray(v)) return bad("Send one JSON-RPC message per request. Batches aren't part of MCP.");
  if (!isObject(v) || v.jsonrpc !== "2.0") return bad('Send a JSON-RPC 2.0 object with "jsonrpc": "2.0".');
  const id = validId(v.id) ? v.id : undefined;
  if (v.method === undefined && "id" in v && ("result" in v || "error" in v)) return { kind: "response" };
  if (typeof v.method !== "string" || !v.method) return bad('A request needs a "method".', id);
  if (v.params !== undefined && !isObject(v.params)) return bad('"params" has to be an object.', id);
  if (!("id" in v)) return { kind: "notification", method: v.method };
  if (id === undefined) return bad('"id" has to be a string or a whole number, and not null.');
  return { kind: "request", id, method: v.method, params: (v.params as Record<string, unknown> | undefined) ?? {} };
}

/** Mcp-Name and Mcp-Param-* values outside plain ASCII come as =?base64?<utf-8 base64>?=. */
export function decodeHeaderValue(v: string): string {
  const m = /^=\?base64\?([A-Za-z0-9+/=]*)\?=$/.exec(v);
  return m ? Buffer.from(m[1], "base64").toString("utf8") : v;
}

type Headers = { get(name: string): string | null };
export type Routing = { ok: true; era: Era; version: string } | { ok: false; status: number; error: RpcError };

/**
 * Which revision a request speaks, and the transport checks that revision asks for. initialize is the legacy
 * handshake. Anything else names its version in MCP-Protocol-Version; a modern request must also carry the same
 * version and its capabilities in params._meta, and mirror its method (and a tools/call its tool name) in the
 * Mcp-Method and Mcp-Name headers.
 */
export function route(msg: { method: string; params: Record<string, unknown> }, headers: Headers): Routing {
  if (msg.method === "initialize") return { ok: true, era: "legacy", version: "" };
  const header = headers.get("mcp-protocol-version")?.trim();
  const meta = isObject(msg.params._meta) ? msg.params._meta : {};
  // 2025-06-18 and 2025-11-25: a request with no version header is an older client, and is served as one.
  if (!header && meta[META_VERSION] === undefined) return { ok: true, era: "legacy", version: "" };
  if (!header) return { ok: false, status: 400, error: { code: RPC.HEADER_MISMATCH, message: "Send the MCP-Protocol-Version header with every request." } };
  if (!SUPPORTED_VERSIONS.includes(header))
    return { ok: false, status: 400, error: { code: RPC.UNSUPPORTED_VERSION, message: "Unsupported protocol version", data: { supported: [...SUPPORTED_VERSIONS], requested: header } } };
  if ((LEGACY_VERSIONS as readonly string[]).includes(header)) return { ok: true, era: "legacy", version: header };
  if (typeof meta[META_VERSION] !== "string" || !isObject(meta[META_CAPS]))
    return { ok: false, status: 400, error: { code: RPC.INVALID_PARAMS, message: `params._meta needs "${META_VERSION}" and "${META_CAPS}".` } };
  const mismatch = (message: string): Routing => ({ ok: false, status: 400, error: { code: RPC.HEADER_MISMATCH, message } });
  if (meta[META_VERSION] !== header) return mismatch(`Header mismatch: MCP-Protocol-Version is "${header}" but _meta says "${String(meta[META_VERSION])}".`);
  const method = headers.get("mcp-method");
  if (method === null) return mismatch("Send the Mcp-Method header with every request.");
  if (method !== msg.method) return mismatch(`Header mismatch: Mcp-Method is "${method}" but the body says "${msg.method}".`);
  if (msg.method === "tools/call" && typeof msg.params.name === "string") {
    const name = headers.get("mcp-name");
    if (name === null) return mismatch("Send the Mcp-Name header with tools/call.");
    if (decodeHeaderValue(name) !== msg.params.name) return mismatch(`Header mismatch: Mcp-Name is "${decodeHeaderValue(name)}" but the body says "${msg.params.name}".`);
  }
  return { ok: true, era: "modern", version: header };
}

/** The version an initialize is answered with: the one asked for when it is a legacy one, else the newest legacy one. */
export const negotiate = (requested: unknown) => ((LEGACY_VERSIONS as readonly string[]).includes(requested as string) ? (requested as string) : LEGACY_VERSIONS[0]);

const LOCAL_HOSTNAMES = ["localhost", "127.0.0.1"];

/**
 * DNS rebinding guard the transport requires: a request that carries an Origin must come from Outlly itself. AI
 * clients are not browsers and send none. The list is fixed configuration, never the Host header, which the caller
 * chooses. Local addresses are only trusted outside production.
 */
export function originAllowed(origin: string | null, allowedOrigins: string[], allowLocal: boolean): boolean {
  if (origin === null) return true;
  try {
    const u = new URL(origin);
    if (allowLocal && (u.protocol === "http:" || u.protocol === "https:") && LOCAL_HOSTNAMES.includes(u.hostname)) return true;
    return allowedOrigins.includes(u.origin);
  } catch {
    return false;
  }
}

/**
 * RFC 6750 s3.1: a request that sent no credentials gets the bare challenge, with no error code. One that sent a key
 * that didn't work says so. error_description may hold only printable ASCII without " and \.
 */
export function bearerChallenge(description: string, hadCreds: boolean): string {
  if (!hadCreds) return 'Bearer realm="outlly"';
  const clean = description.replace(/[^\x20-\x7e]|["\\]/g, "").trim();
  return `Bearer realm="outlly", error="invalid_token", error_description="${clean}"`;
}
