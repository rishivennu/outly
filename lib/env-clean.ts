/**
 * Dashboard copy-paste often brings a trailing newline or space along with a value
 * (Vercel keeps it verbatim). That silently breaks URLs and database strings, so every
 * setting is trimmed once, before Prisma or the env schema reads it. APP_URL also loses
 * any trailing slash, so links never come out as "//api".
 */
for (const [k, v] of Object.entries(process.env)) {
  if (typeof v === "string" && v !== v.trim()) process.env[k] = v.trim();
}
// R1355: an empty APP_URL (a Docker build without the ARG) means unset, so the schema default (lib/site-url.ts) applies.
if (process.env.APP_URL === "") delete process.env.APP_URL;
if (process.env.APP_URL) process.env.APP_URL = process.env.APP_URL.replace(/\/+$/, "");
export {};
