import { notFound } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { HttpError } from "@/lib/http";
import { entitlements } from "@/lib/billing/entitlements";
import { editorOpenFor } from "@/lib/editor/switch";
import { getProject } from "@/lib/editor/projects";
import { exportMaxP } from "@/lib/editor/doc-core";
import { ProjectScreen } from "@/components/editor/ProjectScreen";

export const dynamic = "force-dynamic";

export function generateMetadata() {
  return { title: "Editor" };
}

/** R1562: one Editor project. Another studio's id, a deleted project or a closed Editor is the 404 page. */
export default async function EditorProjectPage(props: { params: Promise<{ id: string }> }) {
  const { id } = await props.params;
  const user = (await getCurrentUser())!;
  if (id.length > 64 || !(await editorOpenFor(user.id))) notFound();
  const project = await getProject(user.id, id).catch((e) => {
    if (e instanceof HttpError && e.status === 404) return null;
    throw e;
  });
  if (!project) notFound();
  const e = await entitlements(user.id);
  return (
    <div className="page-frame frame-wide pb-16 pt-6 lg:pt-10">
      <ProjectScreen initial={project} maxP={exportMaxP(e.planSlug, e.editorExportP)} planName={e.planName} />
    </div>
  );
}
