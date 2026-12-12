import { z } from "zod";
import { clientIp, json, route } from "@/lib/http";
import { countView } from "@/lib/bio";

export const dynamic = "force-dynamic";

const Body = z.object({ handle: z.string().max(40) });

/** R1457: a visitor opened /@handle (sent once by the page after it loads, so link previews and prefetches don't count). */
export const POST = route(
  async (req) => {
    const { handle } = Body.parse(await req.json());
    const counted = await countView(handle.toLowerCase(), clientIp(req), req.headers.get("user-agent"));
    return json({ ok: true, counted }, { headers: { "cache-control": "no-store" } });
  },
  { auth: false, limit: [60, 60_000] },
);
