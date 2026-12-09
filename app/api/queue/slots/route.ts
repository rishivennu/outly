import { z } from "zod";
import { HttpError, json, route } from "@/lib/http";
import { safeTz } from "@/lib/pip/range";
import { loadSlots, saveSlots } from "@/lib/slots-server";

export const dynamic = "force-dynamic";

/** Editors draft; the owner and managers decide when things go out, so they keep the queue. */
const canEdit = (role: string) => role !== "editor";

/** R1421: the studio's weekly posting slots, in the owner's time zone. */
export const GET = route(async (_req, { user }) => json({ slots: await loadSlots(user.id), timezone: safeTz(user.timezone), canEdit: canEdit(user.role) }));

/** `base` is the list the client loaded: with it the save is a merge (see saveSlots), without it a full replace. */
const Body = z.object(
  { slots: z.array(z.unknown(), "Send the slots as a list."), base: z.array(z.unknown(), "Send the slots you started from as a list.").optional() },
  "Send the slots as a list.",
);

export const PUT = route(
  async (req, { user }) => {
    if (!canEdit(user.role)) throw new HttpError(403, "Editors can't change queue slots. Ask the owner or a manager.", "ROLE");
    const raw = await req.json().catch(() => {
      throw new HttpError(400, "That request couldn't be read. Refresh the page and try again.", "BAD_JSON");
    });
    const body = Body.parse(raw);
    const slots = await saveSlots(user.id, body.slots, body.base);
    return json({ slots, timezone: safeTz(user.timezone), canEdit: true });
  },
  { limit: [30, 60_000] },
);
