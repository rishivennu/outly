import { z } from "zod";
import { json } from "@/lib/http";
import { adminRoute } from "@/lib/admin/route";
import { changeQuickReplies, quickReplies } from "@/lib/support/quick-replies";
import { QR_TEXT_MAX, QR_TITLE_MAX, QrError } from "@/lib/support/quick-replies-core";

export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "private, no-store" };

/** R1380: every quick reply the console offers (Outlly's own, with the team's wording, then the team's). */
export const GET = adminRoute("live", async () => json({ replies: await quickReplies() }, { headers: NO_STORE }), [120, 60_000]);

const Id = z.string().min(1).max(60);
const Body = z.discriminatedUnion("op", [
  z.object({ op: z.literal("save"), id: Id.nullish(), category: z.string().max(30), title: z.string().max(QR_TITLE_MAX * 2), text: z.string().max(QR_TEXT_MAX * 2) }),
  z.object({ op: z.literal("delete"), id: Id }),
  z.object({ op: z.literal("reset"), id: Id }),
]);

/** Add, reword, delete or reset one template. The answer is the whole new list, so the console never guesses. */
export const POST = adminRoute("live", async (req, { admin }) => {
  const b = Body.parse(await req.json());
  try {
    return json(await changeQuickReplies(admin, b), { headers: NO_STORE });
  } catch (e) {
    if (e instanceof QrError) return json({ error: e.message, code: "QUICK_REPLY" }, { status: e.status, headers: NO_STORE });
    throw e;
  }
}, [60, 60_000]);
