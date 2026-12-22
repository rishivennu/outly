import { realUserId } from "@/lib/auth";
import { json, route } from "@/lib/http";
import { assertEditor } from "@/lib/editor/switch";
import { useTemplate } from "@/lib/editor/brand";

export const dynamic = "force-dynamic";

/**
 * R1567: a new project from a template. Body { name?, mediaId?, clientKey? }: with a video or photo from the library
 * it takes the template's first slot. 201 when made, 200 when the clientKey matched a project made before.
 */
export const POST = route(
  async (req, { user, params }) => {
    await assertEditor(user.id);
    const r = await useTemplate(user.id, { id: realUserId(user) }, params.id, await req.json().catch(() => ({})));
    return json(r, { status: r.created ? 201 : 200 });
  },
  { limit: [30, 60_000], maxBody: 1_000 },
);
