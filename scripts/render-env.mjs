// R1312: copy the Vercel production environment to a Render service, 1:1.
//   bunx vercel env pull .env.vercel --environment=production     (then)
//   RENDER_API_KEY=... node scripts/render-env.mjs <serviceId> .env.vercel [--overrides file] [--drop A,B] [--dry]
// Vercel's own variables (VERCEL, VERCEL_*, NX_DAEMON, TURBO_*) and the Marketplace extras the app never reads
// (POSTGRES_URL, PRISMA_DATABASE_URL) are dropped: the app's RENDER branches take over (instrumentation-node.ts,
// lib/http.ts, lib/db.ts). Everything else keeps its exact name and value. Replaces the service's whole env in one
// PUT, so a re-run is idempotent. Prints names only, never values.
// R1345: `vercel env pull` writes "[SENSITIVE]" for variables marked Sensitive in Vercel (their values cannot leave
// Vercel). Such a placeholder must never reach Render: supply the real value in the --overrides file (same KEY=value
// format, kept outside git) or name the key in --drop (the app falls back: e.g. VAPID_* -> the pair kept in the
// Setting table). The script refuses to run while any placeholder remains.
import { readFileSync } from "node:fs";

/** .env parser for what `vercel env pull` writes: KEY="value" with \n escapes, KEY=value, comments, blank lines. */
export function parseEnv(text) {
  const out = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const m = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!m) continue;
    let v = m[2];
    if (v.startsWith('"') && v.endsWith('"')) v = v.slice(1, -1).replace(/\\n/g, "\n").replace(/\\"/g, '"');
    else if (v.startsWith("'") && v.endsWith("'")) v = v.slice(1, -1);
    out[m[1]] = v;
  }
  return out;
}

const VERCEL_ONLY = /^(VERCEL|VERCEL_.*|NX_DAEMON|TURBO_.*|NEXT_PUBLIC_VERCEL_.*|POSTGRES_URL|PRISMA_DATABASE_URL)$/;
/** What `vercel env pull` writes in place of a Sensitive variable's value. */
export const SENSITIVE_PLACEHOLDER = "[SENSITIVE]";
/** Pinned on Render regardless of what Vercel had (render.yaml fixed values). */
const PINNED = { DATABASE_PROVIDER: "postgresql", PORT: "10000", NEXT_TELEMETRY_DISABLED: "1", FFMPEG_PATH: "/usr/bin/ffmpeg", FFPROBE_PATH: "/usr/bin/ffprobe", APP_URL: "https://www.outlly.com" };

/**
 * @param vars parsed `vercel env pull` file
 * @param overrides real values for the Sensitive placeholders (and anything else to force), parsed the same way
 * @param drop keys to leave out on purpose (the app has a fallback for them)
 * @returns env to PUT, what was dropped, and `missing`: keys still holding the placeholder (the PUT must not happen)
 */
export function plan(vars, overrides = {}, drop = []) {
  const skip = new Set(drop);
  const kept = Object.fromEntries(Object.entries(vars).filter(([k]) => !VERCEL_ONLY.test(k) && !skip.has(k)));
  const dropped = Object.keys(vars).filter((k) => VERCEL_ONLY.test(k) || skip.has(k));
  const env = { ...kept, ...overrides, ...PINNED };
  const missing = Object.keys(env).filter((k) => env[k] === SENSITIVE_PLACEHOLDER).sort();
  return { env, dropped, missing };
}

/** `--overrides f --drop A,B --dry` out of argv; positionals are what is left. */
export function parseArgs(argv) {
  const out = { positional: [], overrides: "", drop: [], dry: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--dry") out.dry = true;
    else if (a === "--overrides") out.overrides = argv[++i] ?? "";
    else if (a === "--drop") out.drop.push(...(argv[++i] ?? "").split(",").map((s) => s.trim()).filter(Boolean));
    else if (!a.startsWith("--")) out.positional.push(a);
  }
  return out;
}

export async function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  const [serviceId, file] = args.positional;
  const DRY = args.dry;
  const KEY = process.env.RENDER_API_KEY;
  if (!serviceId || !file) { console.error("usage: node scripts/render-env.mjs <serviceId> <envfile> [--overrides file] [--drop A,B] [--dry]"); process.exit(2); }
  if (!KEY && !DRY) { console.error("RENDER_API_KEY is not set"); process.exit(2); }
  const overrides = args.overrides ? parseEnv(readFileSync(args.overrides, "utf8")) : {};
  const { env, dropped, missing } = plan(parseEnv(readFileSync(file, "utf8")), overrides, args.drop);
  console.log(`${Object.keys(env).length} variables -> ${serviceId}; dropped: ${dropped.join(", ") || "none"}; overridden: ${Object.keys(overrides).sort().join(", ") || "none"}`);
  console.log(Object.keys(env).sort().join(" "));
  if (missing.length) {
    console.error(`${missing.length} value(s) are still the Vercel "[SENSITIVE]" placeholder: ${missing.join(", ")}. Put the real value in --overrides or name the key in --drop.`);
    process.exit(3);
  }
  if (DRY) return;
  const body = Object.entries(env).map(([key, value]) => ({ key, value }));
  const r = await fetch(`https://api.render.com/v1/services/${serviceId}/env-vars`, {
    method: "PUT",
    headers: { authorization: `Bearer ${KEY}`, "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(body),
  });
  if (!r.ok) { console.error(`Render API ${r.status}: ${(await r.text()).slice(0, 300)}`); process.exit(1); }
  console.log(`Render API ${r.status}: environment replaced (${body.length} variables). Trigger a deploy for it to apply.`);
}

if ((process.argv[1] ?? "").replace(/\\/g, "/").endsWith("scripts/render-env.mjs")) await main();
