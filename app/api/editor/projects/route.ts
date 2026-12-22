import { realUserId } from "@/lib/auth";
import { HttpError, json, route } from "@/lib/http";
import { assertEditor } from "@/lib/editor/switch";
import { CreateBody, Q_MAX, SORTS, createProject, isSort, listProjects } from "@/lib/editor/projects";

export const dynamic = "force-dynamic";

/**
 * R1562: this studio's Editor projects. ?q= searches names, ?sort=edited|created|name, ?archived=1 lists the archived
 * ones, ?cursor= is the next page. 404 while the Editor is closed for this studio.
 */
export const GET = route(async (req, { user }) => {
  await assertEditor(user.id);
  const q = req.nextUrl.searchParams;
  const sort = q.get("sort");
  if (sort !== null && !isSort(sort)) throw new HttpError(400, `Pick a sort: ${SORTS.join(", ")}.`, "BAD_SORT");
  const cursor = q.get("cursor");
  const r = await listProjects(user.id, { q: q.get("q")?.slice(0, Q_MAX) ?? null, sort: sort ?? "edited", archived: q.get("archived") === "1", cursor: cursor && cursor.length <= 6 ? cursor : null });
  return json(r, { headers: { "cache-control": "private, no-store" } });
});

/** R1562: a new project, empty or from a file in the library. 201 when made, 200 when the clientKey matched one. */
export const POST = route(
  async (req, { user }) => {
    await assertEditor(user.id);
    const b = CreateBody.parse(await req.json());
    const r = await createProject(user.id, { id: realUserId(user) }, b);
    return json(r, { status: r.created ? 201 : 200 });
  },
  { limit: [30, 60_000] },
);
