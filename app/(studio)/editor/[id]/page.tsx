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

/**
 * R1562: one Editor project. Another studio's id, a deleted project or a closed Editor is the 404 page.
 * R1578: the wrapper's data-editor-workspace makes the page the Editor's own full-screen workspace (globals.css, the
 * R1578 block): the studio's navigation steps out and the page is the visible part of the screen. It pads the safe
 * areas itself (the top one only when no workspace or maintenance bar is above it) and scrolls only when a very short
 * screen cannot hold the panels.
 */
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
    <div data-editor-workspace="" data-lenis-prevent className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain px-2 pb-[max(0.5rem,var(--sa-b))] pt-[max(0.375rem,var(--sa-t))] sm:px-3 lg:px-4 lg:pb-[max(0.75rem,var(--sa-b))] lg:pt-[max(0.75rem,var(--sa-t))]">
      <ProjectScreen initial={project} maxP={exportMaxP(e.planSlug, e.editorExportP)} planName={e.planName} />
    </div>
  );
}
