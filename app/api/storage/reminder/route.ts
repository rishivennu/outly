import { z } from "zod";
import { json, route } from "@/lib/http";
import { snoozeStorage, storageReminderOf } from "@/lib/storage/trash";

export const dynamic = "force-dynamic";

const Body = z.object({ days: z.union([z.literal(3), z.literal(7), z.literal(14), z.literal(21)]) });

export const GET = route(async (_req, { user }) => json(await storageReminderOf(user.id)));

/** R1477: "Remind me" on storage notices: 7, 14 or 21 days, or 3 for "Later". Choosing again replaces the date. */
export const POST = route(
  async (req, { user }) => {
    const b = Body.parse(await req.json());
    return json(await snoozeStorage(user.id, b.days));
  },
  { limit: [20, 60_000] },
);
