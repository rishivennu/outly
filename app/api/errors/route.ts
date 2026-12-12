import { z } from "zod";
import { json, route } from "@/lib/http";
import { getCurrentUser } from "@/lib/auth";
import { recordError } from "@/lib/errors/server";

export const dynamic = "force-dynamic";

const Body = z.object({
  name: z.string().max(80).default("Error"),
  message: z.string().max(1000).default(""),
  stack: z.string().max(8000).nullish(),
  path: z.string().max(600).nullish(),
});

/**
 * R1460: the error screens report what broke in the browser (lib/client/report-error.ts). Signed out too (the
 * marketing pages have error screens), so it is rate limited per visitor and the server caps how many new kinds of
 * browser error it keeps an hour. Errors the server already saw (they carry a digest) are not sent at all.
 */
export const POST = route(
  async (req) => {
    const b = Body.parse(await req.json());
    const user = await getCurrentUser().catch(() => null);
    recordError({ kind: "browser", source: "browser", title: `${b.name || "Error"}: ${b.message || "(no message)"}`, stack: b.stack ?? null, path: b.path ?? null, userId: user && !user.viewAs ? user.id : null });
    return json({ ok: true });
  },
  { auth: false, limit: [10, 60_000] },
);
