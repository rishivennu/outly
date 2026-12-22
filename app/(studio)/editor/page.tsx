import { notFound } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { entitlements } from "@/lib/billing/entitlements";
import { editorOpenFor } from "@/lib/editor/switch";
import { listProjects } from "@/lib/editor/projects";
import { exportMaxP } from "@/lib/editor/doc-core";
import { EditorDashboard } from "@/components/editor/EditorDashboard";

export const dynamic = "force-dynamic";

export function generateMetadata() {
  return { title: "Editor" };
}

/**
 * R1562: the Editor (Phase 1 of docs/studio-plan.md). Shown while its admin switch is on (Admin > Social platforms,
 * Studio sections), or to a super admin who owns this studio; anyone else gets the 404 page. The projects come with
 * the first paint; the plan's export size comes from Admin > Pricing (Plan.editorExportP).
 */
export default async function EditorPage() {
  const user = (await getCurrentUser())!;
  if (!(await editorOpenFor(user.id))) notFound();
  const [list, e] = await Promise.all([listProjects(user.id).catch(() => ({ projects: [], nextCursor: null, total: 0 })), entitlements(user.id)]);
  return (
    <div className="page-frame space-y-5 pb-16 pt-8 lg:pt-14">
      <EditorDashboard
        initial={list}
        maxP={exportMaxP(e.planSlug, e.editorExportP)}
        planName={e.planName}
        header={
          <header className="min-w-0 max-w-2xl">
            <h1 className="display st-title">Editor</h1>
            <p className="mt-1 text-[14px] text-muted-foreground pwa:hidden">Put your videos and photos together into one piece, in any shape. Your files stay where they are; a project only points at them.</p>
          </header>
        }
      />
    </div>
  );
}
