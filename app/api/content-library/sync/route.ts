import { z } from "zod";
import { json, route } from "@/lib/http";
import { VAULT_MAX_PICK } from "@/lib/vault/core";
import { startSync } from "@/lib/vault/sync";

export const dynamic = "force-dynamic";

const body = z.object({ accountIds: z.array(z.string().regex(/^[A-Za-z0-9]{1,40}$/)).min(1).max(VAULT_MAX_PICK).optional() });

/** R1495: import (or catch up on) the post history of these accounts, or of every account this person may see. */
export const POST = route(
  async (req, { user }) => {
    const b = body.parse(await req.json().catch(() => ({})));
    return json({ results: await startSync(user, b.accountIds ?? null) });
  },
  { limit: [10, 60_000] },
);
