"use client";
import { useEffect, useState } from "react";
import { FilePlus2, LayoutTemplate, Pencil, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/field";
import { PopMenu } from "@/components/shared/PopMenu";
import { Sheet } from "@/components/shared/Sheet";
import { useToast } from "@/components/shared/Toast";
import { useUndoDelete } from "@/components/shared/useUndoDelete";
import { api } from "@/lib/client/api";
import type { TemplateView } from "@/lib/editor/brand";
import { NAME_MAX, isAspect } from "@/lib/editor/doc-core";
import type { ProjectView } from "@/lib/editor/projects";
import type { LibraryFile } from "@/lib/media/library-core";
import { FilePicker } from "./FilePicker";
import { lengthWords, newKey, shapeBox } from "./view-core";

const errText = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong. Try again.");

/** "9:16 · 0:15 · 2 places for files · 3 texts" */
export function templateLine(t: Pick<TemplateView, "aspect" | "durationMs" | "slots" | "texts">): string {
  return [t.aspect, t.durationMs ? lengthWords(t.durationMs) : null, t.slots ? `${t.slots} ${t.slots === 1 ? "place" : "places"} for files` : null, t.texts ? `${t.texts} ${t.texts === 1 ? "text" : "texts"}` : null].filter(Boolean).join(" · ");
}

/**
 * R1567: the studio's templates on the Editor's first page (saved from a project under Smart tools). "Use" starts a
 * new project with the template's layout and text; "Use with a file" also puts a video or photo from the library in
 * its first place. Nothing is shown while a studio has no templates.
 */
export function TemplatesShelf({ onOpen }: { onOpen: (projectId: string) => void }) {
  const toast = useToast();
  const later = useUndoDelete();
  const [list, setList] = useState<TemplateView[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [filling, setFilling] = useState<TemplateView | null>(null);
  const [renaming, setRenaming] = useState<TemplateView | null>(null);

  useEffect(() => {
    let off = false;
    // A list that can't be loaded is left out: the projects below don't depend on it.
    api<{ templates: TemplateView[] }>("/api/editor/templates").then((r) => !off && setList(r.templates), () => {});
    return () => {
      off = true;
    };
  }, []);

  async function start(t: TemplateView, file?: LibraryFile) {
    if (busy) return;
    setBusy(file ? file.id : t.id);
    try {
      const r = await api<{ project: ProjectView }>(`/api/editor/templates/${encodeURIComponent(t.id)}/use`, { method: "POST", json: { clientKey: newKey(), ...(file ? { mediaId: file.id } : {}) } });
      setFilling(null);
      onOpen(r.project.id);
    } catch (e) {
      toast(errText(e), "error");
    } finally {
      setBusy(null);
    }
  }

  async function rename(t: TemplateView, name: string) {
    try {
      const r = await api<{ template: TemplateView }>(`/api/editor/templates/${encodeURIComponent(t.id)}`, { method: "PATCH", json: { name } });
      setList((l) => l.map((x) => (x.id === t.id ? r.template : x)));
      setRenaming(null);
    } catch (e) {
      toast(errText(e), "error");
    }
  }

  function remove(t: TemplateView) {
    const at = list.findIndex((x) => x.id === t.id);
    setList((l) => l.filter((x) => x.id !== t.id));
    const url = `/api/editor/templates/${encodeURIComponent(t.id)}`;
    later(`editor-template:${t.id}`, {
      commit: () => api(url, { method: "DELETE" }),
      flush: () => void fetch(url, { method: "DELETE", keepalive: true }).catch(() => {}),
      restore: () => setList((l) => (l.some((x) => x.id === t.id) ? l : [...l.slice(0, at), t, ...l.slice(at)])),
      onFail: (e) => toast(errText(e), "error"),
    }, "Template deleted. Projects made from it stay.");
  }

  if (!list.length) return null;
  return (
    <section aria-labelledby="editor-templates-title" data-testid="editor-templates">
      <h2 id="editor-templates-title" className="text-[15px] font-semibold">
        Templates
      </h2>
      <ul className="mt-2 flex gap-3 overflow-x-auto pb-1">
        {list.map((t) => {
          const box = isAspect(t.aspect) ? shapeBox(t.aspect) : { width: 20, height: 20 };
          return (
            <li key={t.id} data-testid={`editor-template-${t.id}`} className="flex w-64 shrink-0 flex-col gap-2.5 rounded-3xl bg-card p-3.5 hairline">
              <div className="flex items-start gap-3">
                <span className="grid h-9 w-9 shrink-0 place-items-center text-muted-foreground" aria-hidden>
                  <span className="block rounded-[4px] border-2 border-current" style={{ width: box.width, height: box.height }} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[14px] font-semibold">{t.name}</span>
                  <span className="mt-0.5 block text-[12px] leading-snug text-muted-foreground">{templateLine(t)}</span>
                </span>
                <PopMenu
                  label={`More for the template ${t.name}`}
                  items={[
                    { id: "rename", label: "Rename", icon: Pencil, onSelect: () => setRenaming(t) },
                    { id: "delete", label: "Delete", icon: Trash2, danger: true, onSelect: () => remove(t) },
                  ]}
                />
              </div>
              <div className="mt-auto flex flex-wrap gap-1.5">
                <Button variant="lime" size="sm" disabled={!!busy} onClick={() => void start(t)} data-testid={`editor-template-use-${t.id}`} aria-label={`Start a project from the template ${t.name}`}>
                  <LayoutTemplate className="h-4 w-4" aria-hidden />
                  {busy === t.id ? "Starting..." : "Use"}
                </Button>
                {t.slots > 0 && (
                  <Button variant="subtle" size="sm" disabled={!!busy} onClick={() => setFilling(t)} data-testid={`editor-template-fill-${t.id}`} aria-label={`Start a project from the template ${t.name} with a file from your library`}>
                    <FilePlus2 className="h-4 w-4" aria-hidden />
                    Use with a file
                  </Button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      <FilePicker open={!!filling} onOpenChange={(o) => !o && setFilling(null)} onPick={(f) => filling && void start(filling, f)} title={filling ? `A file for "${filling.name}"` : "Pick a file"} busyId={busy} />
      <RenameTemplate template={renaming} onClose={() => setRenaming(null)} onSave={rename} />
    </section>
  );
}

function RenameTemplate({ template, onClose, onSave }: { template: TemplateView | null; onClose: () => void; onSave: (t: TemplateView, name: string) => Promise<void> }) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (template) setName(template.name);
  }, [template]);
  const clean = name.trim();
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!template || busy || !clean) return;
    setBusy(true);
    await onSave(template, clean);
    setBusy(false);
  };
  return (
    <Sheet open={!!template} onOpenChange={(o) => !o && onClose()} title="Rename template" side="center">
      <form onSubmit={submit} className="space-y-4 pt-2">
        <div>
          <Label htmlFor="ed-template-rename">Name</Label>
          <Input id="ed-template-rename" value={name} maxLength={NAME_MAX} onChange={(e) => setName(e.target.value)} autoComplete="off" autoFocus />
        </div>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="lime" disabled={busy || !clean || clean === template?.name}>
            {busy ? "Saving..." : "Save"}
          </Button>
        </div>
      </form>
    </Sheet>
  );
}
