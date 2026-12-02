import { z } from "zod";
import { json } from "@/lib/http";
import { adminRoute } from "@/lib/admin/route";
import { WorkshopPatch } from "@/lib/workshops/core";
import { sentOnly } from "@/lib/patch-body";
import { adminWorkshop, deleteWorkshop, setWorkshopStatus, syncWorkshopCalendar, toView, updateWorkshop } from "@/lib/workshops/server";

type Ctx = { params: { id: string } };

/** One workshop with its registrations. */
export const GET = adminRoute<Ctx>("workshops", async (_req, { params }) => json(await adminWorkshop(params.id)));

const Patch = z.object({
  workshop: WorkshopPatch.optional(),
  /** publish | cancelled | completed | draft, applied after the field changes. */
  status: z.enum(["published", "cancelled", "completed", "draft"]).optional(),
  /** Retry the Google Calendar sync by hand. */
  resync: z.boolean().optional(),
});

export const PATCH = adminRoute<Ctx>("workshops", async (req, { params, admin }) => {
  const raw: unknown = await req.json();
  const body = Patch.parse(raw);
  // R1354: only the fields sent. WorkshopPatch (a .partial()) still fills summary "", capacity 0, timezone and the rest.
  const fields = body.workshop ? sentOnly(body.workshop, (raw as { workshop?: unknown }).workshop) : null;
  let w = fields && Object.keys(fields).length ? await updateWorkshop(params.id, fields, admin) : null;
  if (body.status) w = await setWorkshopStatus(params.id, body.status, admin);
  if (body.resync) await syncWorkshopCalendar(params.id);
  const out = await adminWorkshop(params.id);
  return json({ ...out, workshop: w ? toView(w, { admin: true }) : out.workshop });
});

export const DELETE = adminRoute<Ctx>("workshops", async (_req, { params, admin }) => {
  await deleteWorkshop(params.id, admin);
  return json({ ok: true });
});
