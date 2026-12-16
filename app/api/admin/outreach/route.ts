import { z } from "zod";
import { db } from "@/lib/db";
import { HttpError, json } from "@/lib/http";
import { adminRoute } from "@/lib/admin/route";

export const dynamic = "force-dynamic";

const Id = z.string().trim().min(1).max(64);

/** R1498: one outreach thread, oldest message first, with the lead's details and the unsent draft. */
export const GET = adminRoute("growth", async (req) => {
  const id = Id.parse(req.nextUrl.searchParams.get("id") ?? "");
  const lead = await db.outreachLead.findUnique({ where: { id }, include: { messages: { orderBy: { at: "asc" } } } });
  if (!lead) throw new HttpError(404, "That thread is gone. Refresh the list.", "NOT_FOUND");
  return json({ lead }, { headers: { "cache-control": "no-store" } });
});

const Post = z.object({ action: z.enum(["read", "unread"]), id: Id });

/** Opening a thread marks it read; "Mark unread" puts it back on the New replies list. */
export const POST = adminRoute("growth", async (req) => {
  const b = Post.parse(await req.json());
  const r = await db.outreachLead.updateMany({ where: { id: b.id }, data: { unread: b.action === "unread" } });
  if (!r.count) throw new HttpError(404, "That thread is gone. Refresh the list.", "NOT_FOUND");
  return json({ ok: true, unread: b.action === "unread" });
}, [120, 60_000]);
