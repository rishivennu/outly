import { z } from "zod";
import { json, route } from "@/lib/http";
import { FeedbackBody } from "@/lib/feedback-core";
import { askFeedback, dismissFeedback, submitFeedback } from "@/lib/feedback";

export const dynamic = "force-dynamic";

const Dismiss = z.object({ dismiss: z.literal(true) }).strict();

/** R1475: should the day-1 feedback card show? False under View as, for team members, and once answered or closed. */
export const GET = route(async (_req, { user }) => json({ ask: await askFeedback(user) }), { limit: [30, 60_000] });

/** Send the answer (a rating, optional topics and comment), or `{ dismiss: true }` for "Not now". Safe to retry. */
export const POST = route(
  async (req, { user }) => {
    const raw: unknown = await req.json().catch(() => null);
    if (Dismiss.safeParse(raw).success) return json({ ok: true, state: await dismissFeedback(user) });
    const body = FeedbackBody.parse(raw);
    await submitFeedback(user, body);
    return json({ ok: true, state: "done" });
  },
  { limit: [10, 60_000] },
);

/** "Not now" (Esc or the close button). */
export const DELETE = route(async (_req, { user }) => json({ ok: true, state: await dismissFeedback(user) }), { limit: [10, 60_000] });
