import { z } from "zod";
import { json, route } from "@/lib/http";
import { VAULT_MAX_PICK } from "@/lib/vault/core";
import { republish } from "@/lib/vault/actions";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

const body = z.object({
  accountIds: z.array(z.string().regex(/^[A-Za-z0-9]{1,40}$/)).min(1, "Pick at least one account.").max(VAULT_MAX_PICK),
  rights: z.boolean().optional(),
  /** The duplicate warnings were shown and the person goes on. */
  ack: z.boolean().optional(),
});

/** R1495: a new draft from this item for the picked accounts, opened in the normal composer. Nothing is published here. */
export const POST = route<{ params: { id: string } }>(
  async (req, { user, params }) => json(await republish(user, params.id, body.parse(await req.json())), { status: 201 }),
  { limit: [20, 60_000] },
);
