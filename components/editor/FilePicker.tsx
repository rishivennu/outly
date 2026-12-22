"use client";
import { useEffect, useRef, useState } from "react";
import { Film, ImageIcon, Search } from "lucide-react";
import { Sheet } from "@/components/shared/Sheet";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/field";
import { api } from "@/lib/client/api";
import { fileLine, type LibraryFile, type LibraryView } from "@/lib/media/library-core";
import { cn } from "@/lib/utils";

type Kind = "all" | "video" | "image";
const KINDS: { value: Kind; label: string }[] = [
  { value: "all", label: "All" },
  { value: "video", label: "Videos" },
  { value: "image", label: "Photos" },
];

/**
 * R1562: pick a video or a photo from the media library (the same list and rules as Content > Library: inside a
 * workspace, its files and the shared ones). PDFs are left out; the Editor can't place them.
 */
export function FilePicker({ open, onOpenChange, onPick, title = "Pick from your library", busyId }: { open: boolean; onOpenChange: (o: boolean) => void; onPick: (f: LibraryFile) => void; title?: string; busyId?: string | null }) {
  const [kind, setKind] = useState<Kind>("all");
  const [q, setQ] = useState("");
  const [view, setView] = useState<LibraryView | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const seq = useRef(0);

  const load = async (cursor?: string) => {
    const n = ++seq.current;
    setLoading(true);
    const p = new URLSearchParams({ kind });
    if (q.trim()) p.set("q", q.trim());
    if (cursor) p.set("cursor", cursor);
    try {
      const v = await api<LibraryView>(`/api/library?${p}`);
      if (n !== seq.current) return;
      setView((old) => (cursor && old ? { ...v, files: [...old.files, ...v.files] } : v));
      setProblem(null);
    } catch (e) {
      if (n === seq.current) setProblem(e instanceof Error ? e.message : "Couldn't load your library.");
    } finally {
      if (n === seq.current) setLoading(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    const t = setTimeout(() => void load(), q ? 250 : 0);
    return () => clearTimeout(t);
    // load reads kind and q itself; these three are its triggers.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, kind, q]);

  const files = (view?.files ?? []).filter((f) => f.kind !== "document");
  return (
    <Sheet open={open} onOpenChange={onOpenChange} title={title} description="Videos and photos you uploaded. Nothing is copied: the project uses the file where it is.">
      <div className="space-y-3 pt-2">
        <div className="flex flex-col gap-2 sm:flex-row">
          <label className="relative flex-1">
            <span className="sr-only">Search files</span>
            <Search aria-hidden className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input value={q} onChange={(e) => setQ(e.target.value.slice(0, 100))} placeholder="Search by name" className="pl-9" />
          </label>
          <div role="radiogroup" aria-label="File type" className="inline-flex rounded-full bg-secondary/60 p-1">
            {KINDS.map((k) => (
              <button key={k.value} type="button" role="radio" aria-checked={kind === k.value} onClick={() => setKind(k.value)} className={cn("min-h-11 flex-1 rounded-full px-3 text-[13px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:flex-none", kind === k.value ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground")}>
                {k.label}
              </button>
            ))}
          </div>
        </div>
        {problem && <p className="text-sm text-destructive">{problem}</p>}
        {!view && loading && <p className="text-sm text-muted-foreground">Loading your files…</p>}
        {view && files.length === 0 && !loading && <p className="text-sm text-muted-foreground">{q ? "No file has that name." : "No videos or photos yet. Upload one in Create or Content first."}</p>}
        <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {files.map((f) => {
            const busy = busyId === f.id;
            return (
              <li key={f.id}>
                <button type="button" disabled={!!busyId} onClick={() => onPick(f)} aria-label={`Use ${f.name}`} className="group block w-full overflow-hidden rounded-2xl bg-secondary text-left hairline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-60">
                  <span className="relative block aspect-square w-full bg-muted">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    {f.thumbnailUrl ? <img src={f.thumbnailUrl} alt="" className="h-full w-full object-cover" loading="lazy" /> : <span className="grid h-full place-items-center text-muted-foreground">{f.kind === "video" ? <Film className="h-6 w-6" aria-hidden /> : <ImageIcon className="h-6 w-6" aria-hidden />}</span>}
                    {busy && <span className="absolute inset-0 grid place-items-center bg-background/70 text-[13px] font-semibold">Opening…</span>}
                  </span>
                  <span className="block px-2.5 py-2">
                    <span className="block truncate text-[13px] font-medium">{f.name}</span>
                    <span className="block truncate text-[12px] text-muted-foreground">{fileLine(f)}</span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
        {view?.nextCursor && (
          <Button variant="subtle" size="sm" disabled={loading} onClick={() => load(view.nextCursor!)}>
            {loading ? "Loading…" : "Load more"}
          </Button>
        )}
      </div>
    </Sheet>
  );
}
