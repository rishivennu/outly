"use client";
import { useState } from "react";
import { Sheet } from "@/components/shared/Sheet";
import type { ExportView } from "@/lib/editor/export-core";
import { ExportManager } from "./export/ExportManager";
import { ExportModal } from "./export/ExportModal";
import type { ExportUiProps } from "./extras";

/**
 * R1563: the export parts as the Editor screen mounts them. The export window picks the size and starts the export;
 * the list shows every export of this project with its progress, and opens by itself once one has started.
 */
export function ExportWindow(p: ExportUiProps) {
  const [added, setAdded] = useState<ExportView | null>(null);
  return (
    <>
      <ExportModal
        open={p.open}
        onOpenChange={p.onOpenChange}
        projectId={p.projectId}
        projectName={p.projectName}
        doc={p.doc}
        maxP={p.maxP}
        planName={p.planName}
        sizes={p.sizes}
        files={p.files}
        unsaved={p.unsaved}
        onStarted={(e) => {
          setAdded(e);
          p.onListOpenChange(true);
        }}
      />
      <Sheet open={p.listOpen} onOpenChange={p.onListOpenChange} title="Exports" description={`Every export of ${p.projectName}. A finished one is also in your Media Library.`}>
        <ExportManager projectId={p.projectId} added={added} className="pt-2" />
      </Sheet>
    </>
  );
}
