import { cookies } from "next/headers";
import { json, route } from "@/lib/http";
import { realUserId } from "@/lib/auth";
import { idempotent } from "@/lib/idempotency";
import { schedulePost } from "@/lib/posts/compose";
import type { SimulationMode } from "@/lib/social/types";

const SIMS: SimulationMode[] = ["realistic", "smooth", "instagram-reconnect", "youtube-flaky", "x-rejects"];

export const POST = route(
  async (req, { user, params }) =>
    // R1294: an Idempotency-Key repeat (the app retrying after a lost answer) gets the first answer back.
    idempotent(req, realUserId(user), `launch:${params.id}`, async () => {
      const body = await req.json();
      const raw = (await cookies()).get("studio_sim")?.value as SimulationMode | undefined;
      const simulate = raw && SIMS.includes(raw) ? raw : "realistic";
      // R1424: the checks and the launch itself live in lib/posts/compose.ts, shared with /api/v1.
      return json(await schedulePost(user, params.id, body, simulate), { status: 202 });
    }),
  { limit: [20, 60_000] },
);
