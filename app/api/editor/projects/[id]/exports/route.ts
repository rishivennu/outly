import { realUserId } from "@/lib/auth";
import { json, route } from "@/lib/http";
import { assertEditor } from "@/lib/editor/switch";
import { createExport, listExports } from "@/lib/editor/export";

export const dynamic = "force-dynamic";

/** R1564: this project's exports (newest 20), this month's export minutes and the largest size the plan exports. */
export const GET = route(
  async (_req, { user, params }) => {
    await assertEditor(user.id);
    return json(await listExports(user.id, params.id), { headers: { "cache-control": "private, no-store" } });
  },
  { limit: [600, 60_000] },
);

/**
 * R1564: export the project as it is saved now. Body { p, codec, quality }. An Idempotency-Key header makes a repeat
 * of the same request answer the export it already made. 403 EXPORT_SIZE_PLAN for a size the plan does not include,
 * 402 EDITOR_MINUTES when the month's minutes are not enough, 409 EXPORTS_BUSY with three already going.
 */
export const POST = route(
  async (req, { user, params }) => {
    await assertEditor(user.id);
    const body = await req.json().catch(() => ({}));
    const r = await createExport(user.id, { id: realUserId(user) }, params.id, body, req.headers.get("idempotency-key"));
    return json(r, { status: r.created ? 201 : 200 });
  },
  { limit: [20, 60_000], maxBody: 4_000 },
);
