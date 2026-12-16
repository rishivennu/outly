import { json, route } from "@/lib/http";
import { syncJob } from "@/lib/vault/sync";

export const dynamic = "force-dynamic";

/** R1495: one account's import progress (the id is the sync's id from POST /api/content-library/sync). */
export const GET = route<{ params: { jobId: string } }>(
  async (_req, { user, params }) => json({ sync: await syncJob(user, params.jobId) }, { headers: { "cache-control": "private, no-store" } }),
  { limit: [240, 60_000] },
);
