"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { FileText, Film, ImageIcon, Plus, Search, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/shared/Toast";
import { useUser } from "@/components/shell/UserContext";
import { useFeatures } from "@/components/shell/Features";
import { ContentHeader } from "@/components/content/ContentTabs";
import { RecoveringThumb } from "@/components/content/RecoveringThumb";
import { api, ApiError } from "@/lib/client/api";
import { fileLine, MEDIA_KINDS, MEDIA_Q_MAX, postHref, useInPostHref, usedByMore, usesLine, type LibraryFile, type LibraryView, type MediaKind } from "@/lib/media/library-core";
import { cn } from "@/lib/utils";

const KIND_LABEL: Record<MediaKind, string> = { all: "All", video: "Videos", image: "Photos", document: "Documents" };
const FOCUS = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";
const SHARED = "";

/**
 * R1373: the media library. Every video and photo the studio has uploaded, to find again and start a post from
 * without a second upload. With "Shared media library" on the plan the team sees it too, each file says who
 * uploaded it, and a file can be filed under one workspace or shared with all of them.
 */
export function MediaLibrary({ initial, blocked }: { initial: LibraryView | null; blocked: string | null }) {
  const toast = useToast();
  const { timezone, workspace: team } = useUser();
  // R1445: the Documents filter shows while LinkedIn document posts are open.
  const { linkedinPdf } = useFeatures();
  const kinds = MEDIA_KINDS.filter((k) => k !== "document" || linkedinPdf);
  const [view, setView] = useState<LibraryView | null>(initial);
  const [files, setFiles] = useState<LibraryFile[]>(initial?.files ?? []);
  const [next, setNext] = useState<string | null>(initial?.nextCursor ?? null);
  const [q, setQ] = useState("");
  const [kind, setKind] = useState<MediaKind>("all");
  const [mine, setMine] = useState(false);
  const [loading, setLoading] = useState(false);
  const [more, setMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  // The first paint is the server's read. Only a change to the search or a filter fetches again.
  const first = useRef(true);
  const seq = useRef(0);

  const url = useCallback(
    (cursor?: string | null) => {
      const p = new URLSearchParams();
      if (q.trim()) p.set("q", q.trim());
      if (kind !== "all") p.set("kind", kind);
      if (mine) p.set("mine", "1");
      if (cursor) p.set("cursor", cursor);
      const s = p.toString();
      return s ? `/api/library?${s}` : "/api/library";
    },
    [q, kind, mine],
  );

  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    const mineSeq = ++seq.current;
    setLoading(true);
    setError(null);
    // Typing waits a moment; a filter tap is felt at once either way.
    const t = setTimeout(() => {
      api<LibraryView>(url())
        .then((r) => {
          if (seq.current !== mineSeq) return;
          setView(r);
          setFiles(r.files);
          setNext(r.nextCursor);
        })
        .catch((e: unknown) => seq.current === mineSeq && setError(e instanceof ApiError ? e.message : "Your files didn't load. Try again in a moment."))
        .finally(() => seq.current === mineSeq && setLoading(false));
    }, 250);
    return () => clearTimeout(t);
  }, [url]);

  const loadMore = async () => {
    if (!next || more) return;
    const mineSeq = seq.current;
    setMore(true);
    try {
      const r = await api<LibraryView>(url(next));
      if (seq.current !== mineSeq) return;
      setFiles((cur) => [...cur, ...r.files.filter((f) => !cur.some((c) => c.id === f.id))]);
      setNext(r.nextCursor);
    } catch (e) {
      toast(e instanceof ApiError ? e.message : "The next files didn't load. Try again.", "error");
    } finally {
      setMore(false);
    }
  };

  const trash = async (f: LibraryFile) => {
    setBusy(f.id);
    try {
      await api(`/api/media/${encodeURIComponent(f.id)}`, { method: "DELETE" });
      setFiles((cur) => cur.filter((x) => x.id !== f.id));
      setConfirm(null);
      // Settings is the owner's: a team member is told who can bring the file back.
      toast(team ? `${f.name} is in Trash. The studio owner can restore it from Settings, Storage within 30 days.` : `${f.name} is in Trash. Restore it from Settings, Storage within 30 days.`, "ok");
    } catch (e) {
      toast(e instanceof ApiError ? e.message : "That file wasn't moved to Trash. Try again.", "error");
    } finally {
      setBusy(null);
    }
  };

  const fileUnder = async (f: LibraryFile, key: string) => {
    const workspace = key === SHARED ? null : key;
    if (workspace === f.workspace) return;
    setBusy(f.id);
    try {
      await api(`/api/library/${encodeURIComponent(f.id)}`, { method: "PATCH", json: { workspace } });
      const name = workspace ? (view?.workspaces.find((w) => w.key === workspace)?.name ?? "that workspace") : null;
      // Inside a workspace, a file filed under another one leaves this list.
      const leaves = !!view?.active && workspace !== null && workspace !== view.active.key;
      setFiles((cur) => (leaves ? cur.filter((x) => x.id !== f.id) : cur.map((x) => (x.id === f.id ? { ...x, workspace } : x))));
      toast(name ? `${f.name} is filed under ${name}.` : `${f.name} is shared with every workspace.`, "ok");
    } catch (e) {
      // A plan limit opens the upgrade popup by itself (lib/client/api); anything else is said here.
      if (!(e instanceof ApiError && e.status === 402)) toast(e instanceof ApiError ? e.message : "That file wasn't moved. Try again.", "error");
    } finally {
      setBusy(null);
    }
  };

  const day = (iso: string) => new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: timezone || "UTC" }).format(new Date(iso));

  if (blocked || !view)
    return (
      <div className="page-frame frame-wide pb-16 pt-8 lg:pt-14">
        <ContentHeader
          eyebrow="Media library"
          title="Not on this plan yet."
          lede={
            <>
              <p className="mt-2 max-w-2xl text-muted-foreground">{blocked ?? "The library didn't load. Refresh the page to try again."}</p>
              <p className="mt-1 max-w-2xl text-sm text-muted-foreground">You can still upload in Create and use the files on your own posts.</p>
            </>
          }
        >
          <div className="relative mt-5 flex">
            <Button asChild variant="lime">
              <Link href="/create">
                <Plus className="h-4 w-4" aria-hidden="true" /> New post
              </Link>
            </Button>
          </div>
        </ContentHeader>
      </div>
    );

  const filtered = !!q.trim() || kind !== "all" || mine;
  const canFile = view.shared && view.workspaces.length > 0;

  return (
    <div className="page-frame frame-wide pb-16 pt-8 lg:pt-14">
      {/* R1497: the Content tabs under the heading replace the back link. */}
      <ContentHeader
        eyebrow="Media library"
        title="Every file, ready to use again."
        lede={
          <>
            <p className="mt-2 max-w-2xl text-sm text-muted-foreground pwa:hidden">
              Everything you upload in Create. Pick one to reuse it in a new post.
              {view.shared ? " Shared with your team." : ""}
            </p>
            {view.active && (
              <p data-library-workspace className="mt-1 max-w-2xl text-sm text-muted-foreground">
                You are in {view.active.name}: these are its files and the ones shared with every workspace. New uploads made here are filed under {view.active.name}.
              </p>
            )}
          </>
        }
      />

      <div className="mt-5 flex flex-wrap items-center gap-3">
        <div className="relative min-w-0 flex-1 basis-64">
          <label htmlFor="lib-q" className="sr-only">
            Search files by name
          </label>
          <Search className="pointer-events-none absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <input
            id="lib-q"
            type="search"
            value={q}
            maxLength={MEDIA_Q_MAX}
            placeholder="Search by file name"
            autoComplete="off"
            onChange={(e) => setQ(e.target.value)}
            className={cn("h-11 w-full rounded-full bg-secondary/50 pl-11 pr-4 text-[15px] hairline", FOCUS)}
          />
        </div>
        <div role="group" aria-label="Kind of file" className="flex gap-1 rounded-full bg-secondary/50 p-1 hairline">
          {kinds.map((k) => (
            <button key={k} type="button" aria-pressed={kind === k} onClick={() => setKind(k)} className={cn("min-h-[36px] touch:min-h-11 rounded-full px-4 text-sm transition-colors", FOCUS, kind === k ? "bg-background font-medium text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground")}>
              {KIND_LABEL[k]}
            </button>
          ))}
        </div>
        {view.shared && (
          <label className="flex min-h-11 cursor-pointer items-center gap-2 rounded-full px-3 text-sm hairline has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2">
            <input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} className="h-5 w-5 accent-[hsl(var(--lime))]" />
            Only my uploads
          </label>
        )}
        <Button asChild variant="outline">
          <Link href="/create">
            <Plus className="h-4 w-4" aria-hidden="true" /> Upload in Create
          </Link>
        </Button>
      </div>

      <p role="status" aria-live="polite" className="mt-4 text-[13px] text-muted-foreground">
        {loading ? "Looking..." : error ? "" : files.length === 0 ? "" : `${files.length}${next ? " or more" : ""} ${files.length === 1 && !next ? "file" : "files"}${filtered ? " match" : ""}`}
      </p>
      {error && (
        <p role="alert" className="mt-2 text-sm text-destructive">
          {error}
        </p>
      )}

      {!loading && !error && files.length === 0 ? (
        <div className="mt-6 grid place-items-center rounded-[28px] bg-secondary/40 px-6 py-14 text-center hairline">
          <p className="text-lg font-semibold">{filtered ? "No files match that." : view.active ? `No files in ${view.active.name} yet.` : "No files yet."}</p>
          <p className="mt-1 max-w-md text-sm text-muted-foreground">{filtered ? "Try another name, or clear the filters." : "Upload a video or a photo in Create and it will be kept here to use again."}</p>
          <div className="mt-6 flex flex-wrap justify-center gap-2">
            {filtered ? (
              <Button variant="outline" onClick={() => { setQ(""); setKind("all"); setMine(false); }}>
                Clear filters
              </Button>
            ) : (
              <Button asChild variant="lime">
                <Link href="/create">
                  <Plus className="h-4 w-4" aria-hidden="true" /> New post
                </Link>
              </Button>
            )}
          </div>
        </div>
      ) : (
        // R1558: as many columns as the width holds (two on a phone, more on a wide screen), every card the same size.
        <ul data-library-grid className={cn("mt-4 grid grid-cols-[repeat(auto-fill,minmax(min(100%,9.5rem),1fr))] gap-3 sm:grid-cols-[repeat(auto-fill,minmax(210px,1fr))] sm:gap-4", loading && "opacity-60")}>
          {files.map((f) => {
            const Icon = f.kind === "image" ? ImageIcon : f.kind === "document" ? FileText : Film;
            const inUse = f.uses > 0;
            return (
              <li key={f.id} data-file={f.id} className="flex min-w-0 flex-col overflow-hidden rounded-[22px] bg-card/70 hairline">
                <div className="relative aspect-[4/5] bg-secondary/60">
                  {f.kind === "document" ? (
                    <div className="grid h-full w-full place-items-center text-muted-foreground">
                      <Icon className="h-8 w-8" aria-hidden="true" />
                    </div>
                  ) : (
                    // R1558: a video with no thumbnail gets one read from the file, or says why not.
                    <RecoveringThumb media={{ id: f.id, thumbnailUrl: f.thumbnailUrl, kind: f.kind }} contain={!!f.width && !!f.height && f.width / f.height >= 0.8} />
                  )}
                  <span className="absolute left-2 top-2 inline-flex items-center gap-1 rounded-full bg-background/85 px-2.5 py-1 text-xs font-medium backdrop-blur">
                    <Icon className="h-3.5 w-3.5" aria-hidden="true" /> {f.kind === "image" ? "Photo" : f.kind === "document" ? "Document" : "Video"}
                  </span>
                </div>
                <div className="flex min-w-0 flex-1 flex-col gap-1 p-3">
                  <p className="truncate text-sm font-medium" title={f.name}>
                    {f.name}
                  </p>
                  <p className="tabular text-[13px] text-muted-foreground">{fileLine(f)}</p>
                  <p className="text-[13px] text-muted-foreground">
                    {day(f.createdAt)}
                    {view.shared && (f.mine ? " by you" : f.uploader ? ` by ${f.uploader}` : "")}
                  </p>
                  <p className="text-[13px] text-muted-foreground">{usesLine(f.uses)}</p>
                  {canFile ? (
                    <div className="mt-1 grid gap-1">
                      <label htmlFor={`lib-ws-${f.id}`} className="text-[13px] text-muted-foreground">
                        Workspace
                      </label>
                      <select id={`lib-ws-${f.id}`} value={f.workspace ?? SHARED} disabled={busy === f.id} onChange={(e) => void fileUnder(f, e.target.value)} className={cn("h-11 w-full min-w-0 rounded-2xl bg-secondary/50 px-3 text-[14px] hairline disabled:opacity-60", FOCUS)}>
                        <option value={SHARED}>Shared with all</option>
                        {view.workspaces.map((w) => (
                          <option key={w.key} value={w.key}>
                            {w.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  ) : (
                    f.workspace && <p className="text-[13px] text-muted-foreground">Workspace: {view.workspaces.find((w) => w.key === f.workspace)?.name ?? f.workspace}</p>
                  )}
                  <div className="mt-auto flex flex-wrap items-center gap-2 pt-2">
                    <Button asChild variant="lime" size="sm" className="min-h-11 flex-1">
                      <Link href={useInPostHref(f)}>
                        Use in a post<span className="sr-only">: {f.name}</span>
                      </Link>
                    </Button>
                    {/* R1558: a file in use keeps its Trash button, which says which posts hold it instead of offering the move. */}
                    <button type="button" disabled={busy === f.id} onClick={() => setConfirm(confirm === f.id ? null : f.id)} aria-expanded={confirm === f.id} aria-label={`Move ${f.name} to Trash`} className={cn("grid h-11 w-11 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground disabled:opacity-60", FOCUS)}>
                      <Trash2 className="h-4 w-4" aria-hidden="true" />
                    </button>
                  </div>
                  {confirm === f.id && inUse && (
                    <div role="alert" data-used-by className="mt-2 grid gap-2 text-[13px]">
                      <span>This file can&apos;t go to Trash while {f.uses === 1 ? "a post uses it" : `${f.uses} posts use it`}. Delete those posts or give them another file first.</span>
                      {f.usedBy.length > 0 && (
                        <ul aria-label={`Posts using ${f.name}`} className="grid gap-1">
                          {f.usedBy.map((u) => (
                            <li key={u.id} className="min-w-0">
                              <Link href={postHref(u.id)} className={cn("block truncate rounded font-medium text-foreground underline underline-offset-4", FOCUS)} title={u.title}>
                                {u.title}
                              </Link>
                            </li>
                          ))}
                        </ul>
                      )}
                      {usedByMore(f) > 0 && <span className="text-muted-foreground">{f.usedBy.length ? `And ${usedByMore(f)} more.` : `${usedByMore(f)} of them ${usedByMore(f) === 1 ? "is" : "are"} outside the accounts you can see.`}</span>}
                      <Button variant="ghost" size="sm" className="min-h-11 justify-self-start" onClick={() => setConfirm(null)}>
                        Close
                      </Button>
                    </div>
                  )}
                  {confirm === f.id && !inUse && (
                    <div role="alert" className="mt-2 grid gap-2 text-[13px]">
                      <span>Move this file to Trash? It can be restored for 30 days.</span>
                      <div className="flex flex-wrap gap-2">
                        <Button variant="danger" size="sm" disabled={busy === f.id} className="min-h-11" onClick={() => void trash(f)}>
                          {busy === f.id ? "Moving..." : "Move to Trash"}
                        </Button>
                        <Button variant="ghost" size="sm" disabled={busy === f.id} className="min-h-11" onClick={() => setConfirm(null)}>
                          Keep
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {next && !loading && (
        <div className="mt-8 flex justify-center">
          <Button variant="outline" disabled={more} onClick={() => void loadMore()}>
            {more ? "Loading..." : "Load more"}
          </Button>
        </div>
      )}

      {!view.shared && !team && (
        <p className="mt-10 max-w-2xl text-[13px] text-muted-foreground">
          On a plan with Shared media library your team uses this library too, each file shows who uploaded it, and files can be filed under a workspace.{" "}
          <Link href="/billing" className={cn("font-medium text-foreground underline underline-offset-4", FOCUS)}>
            See plans
          </Link>
        </p>
      )}
    </div>
  );
}
