"use client";
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Clapperboard } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useFeatures } from "@/components/shell/Features";
import { useToast } from "@/components/shared/Toast";
import { ApiError, api } from "@/lib/client/api";

const newKey = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);

/**
 * R1567: a rendered clip opened as an Editor project (the clip's file on the timeline, the canvas shaped like it).
 * Shown only where the Editor is open for this studio. Pressing it again from the same card opens the same project;
 * one that was deleted meanwhile is made afresh.
 */
export function OpenInEditor({ mediaId, title }: { mediaId: string | null; title: string }) {
  const { editor } = useFeatures();
  const router = useRouter();
  const toast = useToast();
  const key = useRef<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!editor || !mediaId) return null;

  const make = () => api<{ project: { id: string } }>("/api/editor/projects", { method: "POST", json: { mediaId, clientKey: (key.current ??= newKey()), ...(title.trim() ? { name: title.trim().slice(0, 80) } : {}) } });
  const open = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const r = await make().catch((e) => {
        if (!(e instanceof ApiError && e.code === "DELETED")) throw e;
        key.current = null;
        return make();
      });
      router.push(`/editor/${encodeURIComponent(r.project.id)}`);
    } catch (e) {
      toast(e instanceof Error && e.message ? e.message : "This clip couldn't be opened in the Editor. Try again.", "error");
    } finally {
      // Also after a push: coming back to this page must not find the button stuck. A second press opens the same project.
      setBusy(false);
    }
  };
  return (
    <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void open()} data-testid="clip-open-in-editor" aria-label={`Open ${title || "this clip"} in the Editor`}>
      <Clapperboard className="h-4 w-4" aria-hidden /> {busy ? "Opening..." : "Open in Editor"}
    </Button>
  );
}
