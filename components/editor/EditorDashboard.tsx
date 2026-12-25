"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Archive, ArchiveRestore, Clapperboard, Copy, Film, Library, Pencil, Plus, Search, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/field";
import { Sheet } from "@/components/shared/Sheet";
import { PopMenu } from "@/components/shared/PopMenu";
import { useToast } from "@/components/shared/Toast";
import { useUndoDelete } from "@/components/shared/useUndoDelete";
import { api } from "@/lib/client/api";
import { ASPECTS, ASPECT_INFO, NAME_MAX, TIER_LABEL, pLabel, type Aspect } from "@/lib/editor/doc-core";
import { previewShort } from "@/lib/editor/preview-core";
import type { ProjectView, Sort } from "@/lib/editor/projects";
import type { LibraryFile } from "@/lib/media/library-core";
import { cn } from "@/lib/utils";
import { FilePicker } from "./FilePicker";
import { TemplatesShelf } from "./TemplatesShelf";
import { useDeviceTier, useNow, usePreviewQuality } from "./device";
import { SORT_LABEL, cardLine, newKey, ratio, shapeBox } from "./view-core";

type List = { projects: ProjectView[]; nextCursor: string | null; total: number };
type Tab = "projects" | "archived";
const errText = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong. Try again.");

/**
 * R1562: the Editor's home. New project (pick a shape) or start from a file in the library, then the projects: search,
 * sort, archived ones apart, and per project rename, duplicate, archive and delete (with Undo). The line under the title
 * says what the plan exports and how sharp this device's preview will be.
 */
export function EditorDashboard({ initial, header, maxP, planName }: { initial: List; header: ReactNode; maxP: number; planName: string }) {
  const router = useRouter();
  const toast = useToast();
  const later = useUndoDelete();
  const tier = useDeviceTier();
  const quality = usePreviewQuality();
  const now = useNow();
  const [list, setList] = useState<List>(initial);
  const [tab, setTab] = useState<Tab>("projects");
  const [sort, setSort] = useState<Sort>("edited");
  const [q, setQ] = useState("");
  const [loading, setLoading] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [making, setMaking] = useState(false);
  const [picking, setPicking] = useState(false);
  const [opening, setOpening] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<ProjectView | null>(null);
  const first = useRef(true);
  const seq = useRef(0);

  const load = async (cursor?: string) => {
    const n = ++seq.current;
    setLoading(true);
    const p = new URLSearchParams({ sort });
    if (q.trim()) p.set("q", q.trim());
    if (tab === "archived") p.set("archived", "1");
    if (cursor) p.set("cursor", cursor);
    try {
      const r = await api<List>(`/api/editor/projects?${p}`);
      if (n !== seq.current) return;
      setList((old) => (cursor ? { ...r, projects: [...old.projects, ...r.projects.filter((x) => !old.projects.some((o) => o.id === x.id))] } : r));
      setProblem(null);
    } catch (e) {
      if (n === seq.current) setProblem(errText(e));
    } finally {
      if (n === seq.current) setLoading(false);
    }
  };

  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    const t = setTimeout(() => void load(), q ? 250 : 0);
    return () => clearTimeout(t);
    // load reads tab, sort and q itself; these are its triggers.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, sort, q]);

  const open = (id: string) => router.push(`/editor/${encodeURIComponent(id)}`);

  async function create(aspect: Aspect, name: string) {
    try {
      const r = await api<{ project: ProjectView }>("/api/editor/projects", { method: "POST", json: { aspect, clientKey: newKey(), ...(name.trim() ? { name: name.trim() } : {}) } });
      setMaking(false);
      open(r.project.id);
    } catch (e) {
      toast(errText(e), "error");
    }
  }

  async function fromFile(f: LibraryFile) {
    if (opening) return;
    setOpening(f.id);
    try {
      const r = await api<{ project: ProjectView }>("/api/editor/projects", { method: "POST", json: { mediaId: f.id, clientKey: newKey() } });
      setPicking(false);
      open(r.project.id);
    } catch (e) {
      toast(errText(e), "error");
    } finally {
      setOpening(null);
    }
  }

  const patchOne = (p: ProjectView) => setList((l) => ({ ...l, projects: l.projects.map((x) => (x.id === p.id ? p : x)) }));
  const drop = (id: string) => setList((l) => ({ ...l, total: Math.max(0, l.total - 1), projects: l.projects.filter((x) => x.id !== id) }));
  const putBack = (p: ProjectView, at: number) => setList((l) => (l.projects.some((x) => x.id === p.id) ? l : { ...l, total: l.total + 1, projects: [...l.projects.slice(0, at), p, ...l.projects.slice(at)] }));

  async function rename(p: ProjectView, name: string) {
    try {
      const r = await api<{ project: ProjectView }>(`/api/editor/projects/${p.id}`, { method: "PATCH", json: { name } });
      patchOne(r.project);
      setRenaming(null);
    } catch (e) {
      toast(errText(e), "error");
    }
  }

  async function duplicate(p: ProjectView) {
    try {
      const r = await api<{ project: ProjectView }>(`/api/editor/projects/${p.id}/duplicate`, { method: "POST" });
      if (tab === "projects") setList((l) => ({ ...l, total: l.total + 1, projects: [r.project, ...l.projects] }));
      toast(`Made “${r.project.name}”.`, "ok");
    } catch (e) {
      toast(errText(e), "error");
    }
  }

  async function archive(p: ProjectView, archived: boolean) {
    const at = list.projects.findIndex((x) => x.id === p.id);
    drop(p.id);
    try {
      await api(`/api/editor/projects/${p.id}`, { method: "PATCH", json: { archived } });
      toast(archived ? "Archived." : "Back in your projects.", "info", {
        action: {
          label: "Undo",
          onClick: () => {
            void api(`/api/editor/projects/${p.id}`, { method: "PATCH", json: { archived: !archived } }).then(() => putBack(p, at), (e) => toast(errText(e), "error"));
          },
        },
      });
    } catch (e) {
      putBack(p, at);
      toast(errText(e), "error");
    }
  }

  function remove(p: ProjectView) {
    const at = list.projects.findIndex((x) => x.id === p.id);
    drop(p.id);
    const url = `/api/editor/projects/${p.id}`;
    later(`editor:${p.id}`, {
      commit: () => api(url, { method: "DELETE" }),
      flush: () => void fetch(url, { method: "DELETE", keepalive: true }).catch(() => {}),
      restore: () => putBack(p, at),
      onFail: (e) => toast(errText(e), "error"),
    }, "Project deleted. Its files stay in your library.");
  }

  const empty = !loading && list.projects.length === 0;
  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          {header}
          <p className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[13px] text-muted-foreground">
            <span>Exports up to {pLabel(maxP)} on {planName}</span>
            {tier && <span aria-live="polite">Preview on this device: {TIER_LABEL[tier]} (up to {previewShort(quality.choice, tier, quality.lowered)}p)</span>}
          </p>
        </div>
        <div className="flex gap-2">
          <Button variant="subtle" onClick={() => setPicking(true)}>
            <Library className="h-4 w-4" aria-hidden />
            From library
          </Button>
          <Button variant="lime" onClick={() => setMaking(true)}>
            <Plus className="h-4 w-4" aria-hidden />
            New project
          </Button>
        </div>
      </div>

      <TemplatesShelf onOpen={open} />

      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <div role="tablist" aria-label="Projects" className="inline-flex rounded-full bg-secondary/60 p-1">
          {(["projects", "archived"] as const).map((t) => (
            <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => setTab(t)} className={cn("min-h-11 rounded-full px-4 text-[13px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", tab === t ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground")}>
              {t === "projects" ? "Projects" : "Archived"}
            </button>
          ))}
        </div>
        <label className="relative flex-1 sm:max-w-xs">
          <span className="sr-only">Search projects</span>
          <Search aria-hidden className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input value={q} onChange={(e) => setQ(e.target.value.slice(0, 80))} placeholder="Search projects" className="pl-9" />
        </label>
        <label className="flex items-center gap-2 text-[13px] text-muted-foreground sm:ml-auto">
          Sort
          <select value={sort} onChange={(e) => setSort(e.target.value as Sort)} className="h-11 rounded-full bg-secondary px-3 text-[13px] font-medium text-foreground hairline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            {(Object.keys(SORT_LABEL) as Sort[]).map((s) => (
              <option key={s} value={s}>
                {SORT_LABEL[s]}
              </option>
            ))}
          </select>
        </label>
      </div>

      {problem && (
        <p role="alert" className="text-sm text-destructive">
          {problem}{" "}
          <button type="button" className="font-semibold underline underline-offset-4" onClick={() => load()}>
            Try again
          </button>
        </p>
      )}

      {empty ? (
        <div className="grid place-items-center rounded-3xl bg-card px-6 py-14 text-center hairline">
          <Clapperboard className="h-8 w-8 text-muted-foreground" aria-hidden />
          <h2 className="mt-3 text-[17px] font-semibold">{q ? "No project has that name" : tab === "archived" ? "Nothing archived" : "No projects yet"}</h2>
          {!q && tab === "projects" && (
            <>
              <p className="mt-1 max-w-sm text-[14px] text-muted-foreground">Start with an empty canvas, or with a video or photo you already uploaded.</p>
              <div className="mt-4 flex flex-wrap justify-center gap-2">
                <Button variant="lime" onClick={() => setMaking(true)}>
                  <Plus className="h-4 w-4" aria-hidden />
                  New project
                </Button>
                <Button variant="subtle" onClick={() => setPicking(true)}>
                  <Library className="h-4 w-4" aria-hidden />
                  From library
                </Button>
              </div>
            </>
          )}
        </div>
      ) : (
        <ul className={cn("grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4", loading && "opacity-70")} aria-busy={loading}>
          {list.projects.map((p) => (
            <li key={p.id} className="group relative overflow-hidden rounded-3xl bg-card hairline">
              <Link href={`/editor/${encodeURIComponent(p.id)}`} className="block focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring" aria-label={`Open ${p.name}`}>
                <span className="grid aspect-[4/3] w-full place-items-center bg-[hsl(var(--foreground)/0.06)] p-3">
                  <span className="relative block max-h-full max-w-full overflow-hidden rounded-xl bg-black" style={{ aspectRatio: ratio(p.aspect), height: "100%" }}>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    {p.coverUrl ? <img src={p.coverUrl} alt="" className="h-full w-full object-cover" loading="lazy" /> : <span className="grid h-full w-full place-items-center text-white/50"><Film className="h-5 w-5" aria-hidden /></span>}
                  </span>
                </span>
                <span className="block px-3.5 pb-3 pt-2.5 pr-12">
                  <span className="block truncate text-[14px] font-semibold">{p.name}</span>
                  <span className="mt-0.5 block truncate text-[12px] text-muted-foreground">
                    {p.aspect} · {cardLine(p, now)}
                  </span>
                </span>
              </Link>
              <div className="absolute bottom-2 right-1.5">
                <PopMenu
                  label={`More for ${p.name}`}
                  items={[
                    { id: "rename", label: "Rename", icon: Pencil, onSelect: () => setRenaming(p) },
                    { id: "duplicate", label: "Duplicate", icon: Copy, onSelect: () => void duplicate(p) },
                    p.archived ? { id: "unarchive", label: "Bring back", icon: ArchiveRestore, onSelect: () => void archive(p, false) } : { id: "archive", label: "Archive", icon: Archive, onSelect: () => void archive(p, true) },
                    { id: "delete", label: "Delete", icon: Trash2, danger: true, onSelect: () => remove(p) },
                  ]}
                />
              </div>
            </li>
          ))}
        </ul>
      )}

      {list.nextCursor && (
        <div className="flex justify-center">
          <Button variant="subtle" disabled={loading} onClick={() => load(list.nextCursor!)}>
            {loading ? "Loading…" : "Show more"}
          </Button>
        </div>
      )}

      <NewProject open={making} onOpenChange={setMaking} onCreate={create} />
      <FilePicker open={picking} onOpenChange={setPicking} onPick={fromFile} title="Start from a file" busyId={opening} />
      <Rename project={renaming} onClose={() => setRenaming(null)} onSave={rename} />
    </>
  );
}

function NewProject({ open, onOpenChange, onCreate }: { open: boolean; onOpenChange: (o: boolean) => void; onCreate: (a: Aspect, name: string) => Promise<void> }) {
  const [aspect, setAspect] = useState<Aspect>("9:16");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) setName("");
  }, [open]);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    await onCreate(aspect, name);
    setBusy(false);
  };
  return (
    <Sheet open={open} onOpenChange={onOpenChange} title="New project" side="center">
      <form onSubmit={submit} className="space-y-4 pt-2">
        <fieldset>
          <legend className="text-[13px] font-semibold">Shape</legend>
          <div role="radiogroup" aria-label="Shape" className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
            {ASPECTS.map((a) => {
              const box = shapeBox(a);
              const on = aspect === a;
              return (
                <button key={a} type="button" role="radio" aria-checked={on} onClick={() => setAspect(a)} className={cn("flex min-h-[76px] items-center gap-3 rounded-2xl px-3 py-2.5 text-left hairline transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", on ? "bg-lime/20 ring-2 ring-lime" : "bg-secondary/50 hover:bg-secondary")}>
                  <span className="grid h-8 w-8 shrink-0 place-items-center" aria-hidden>
                    <span className="block rounded-[4px] border-2 border-current" style={{ width: box.width, height: box.height }} />
                  </span>
                  <span className="min-w-0">
                    <span className="block text-[13px] font-semibold">
                      {ASPECT_INFO[a].label} <span className="font-normal text-muted-foreground">{a}</span>
                    </span>
                    <span className="block text-[12px] leading-snug text-muted-foreground">{ASPECT_INFO[a].use}</span>
                  </span>
                </button>
              );
            })}
          </div>
        </fieldset>
        <div>
          <Label htmlFor="ed-new-name">Name</Label>
          <Input id="ed-new-name" value={name} maxLength={NAME_MAX} onChange={(e) => setName(e.target.value)} placeholder="Untitled project" autoComplete="off" />
        </div>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="submit" variant="lime" disabled={busy}>
            {busy ? "Creating…" : "Create project"}
          </Button>
        </div>
      </form>
    </Sheet>
  );
}

function Rename({ project, onClose, onSave }: { project: ProjectView | null; onClose: () => void; onSave: (p: ProjectView, name: string) => Promise<void> }) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (project) setName(project.name);
  }, [project]);
  const clean = name.trim();
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!project || busy || !clean) return;
    setBusy(true);
    await onSave(project, clean);
    setBusy(false);
  };
  return (
    <Sheet open={!!project} onOpenChange={(o) => !o && onClose()} title="Rename project" side="center">
      <form onSubmit={submit} className="space-y-4 pt-2">
        <div>
          <Label htmlFor="ed-rename">Name</Label>
          <Input id="ed-rename" value={name} maxLength={NAME_MAX} onChange={(e) => setName(e.target.value)} autoComplete="off" autoFocus />
        </div>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="lime" disabled={busy || !clean || clean === project?.name}>
            {busy ? "Saving…" : "Save"}
          </Button>
        </div>
      </form>
    </Sheet>
  );
}
