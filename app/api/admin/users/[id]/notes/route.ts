import { z } from "zod";
import { json } from "@/lib/http";
import { adminRoute } from "@/lib/admin/route";
import { addNote, deleteNote } from "@/lib/admin/customers";
import { NOTE_MAX } from "@/lib/admin/customers-core";

export const dynamic = "force-dynamic";

const Body = z.object({ body: z.string().max(NOTE_MAX * 2, `Keep a note under ${NOTE_MAX} characters.`) });

/** R1539: a staff note on a customer. Never shown to them; deleted with the account. */
export const POST = adminRoute<{ params: { id: string } }>("users", async (req, { admin, params }) => {
  const b = Body.parse(await req.json());
  const n = await addNote(params.id.slice(0, 40), admin, b.body);
  return json({ ok: true, note: { ...n, createdAt: n.createdAt.toISOString() } });
}, [30, 60_000]);

/** Delete one note (?note=<id>): its author, or a super admin. */
export const DELETE = adminRoute<{ params: { id: string } }>("users", async (req, { admin, params }) => {
  await deleteNote(params.id.slice(0, 40), (req.nextUrl.searchParams.get("note") ?? "").slice(0, 40), admin);
  return json({ ok: true });
}, [30, 60_000]);
