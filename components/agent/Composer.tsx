"use client";
import { useEffect, useRef, useState } from "react";
import { ImagePlus, Library, Paperclip, Send, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/field";
import { Sheet } from "@/components/shared/Sheet";
import { PlatformGlyph } from "@/components/shared/PlatformIcon";
import { useToast } from "@/components/shared/Toast";
import { api, offerUpgrade } from "@/lib/client/api";
import { acceptAttr, limitsProblem, upgradeFor, uploadVideo, useUploadLimits } from "@/lib/client/upload";
import { looksLikePhoto, PHOTO_ACCEPT, uploadPhoto } from "@/lib/client/image";
import type { LibraryFile, LibraryView } from "@/lib/media/library-core";
import type { AccountCapsView, SendResult } from "@/lib/agent/views";
import { fmtHandle } from "@/lib/handle";
import { cn } from "@/lib/utils";
import { agentApi, CARD, errText, PracticeTag, SMALL_BTN } from "./bits";
import { accountChip, EXAMPLES, newClientKey, platformName, unwrap } from "./agent-core";

const MAX_TEXT = 2000;
const MAX_FILES = 10;

type Attached = { key: string; id: string | null; name: string; kind: "video" | "image"; progress: number; thumb: string | null; problem: string | null };

/**
 * What the creator asks for: the instruction, files (uploaded here or picked from the library) and the accounts it is
 * about. Sending creates the run on the server; the page shows only what the server answered.
 */
export function Composer({ accounts, conversationId, disabled, disabledWhy, onSent }: { accounts: AccountCapsView[]; conversationId: string | null; disabled: boolean; disabledWhy: string | null; onSent: (r: SendResult, conversationId: string) => void }) {
  const toast = useToast();
  const lim = useUploadLimits();
  const [text, setText] = useState("");
  const [files, setFiles] = useState<Attached[]>([]);
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [library, setLibrary] = useState(false);
  const key = useRef<string | null>(null);
  const input = useRef<HTMLInputElement>(null);

  const uploading = files.some((f) => !f.id && !f.problem);
  const ready = text.trim().length > 0 && !uploading && !busy && !disabled;

  const patch = (k: string, p: Partial<Attached>) => setFiles((xs) => xs.map((x) => (x.key === k ? { ...x, ...p } : x)));

  const addFile = async (file: File) => {
    const k = `${file.name}-${file.size}-${file.lastModified}`;
    if (files.some((f) => f.key === k)) return;
    const photo = looksLikePhoto(file);
    if (!photo && lim) {
      const problem = limitsProblem(file, lim);
      if (problem) {
        const sell = upgradeFor(problem.kind);
        if (sell) offerUpgrade(problem.message, sell);
        else toast(problem.message, "error");
        return;
      }
    }
    setFiles((xs) => [...xs, { key: k, id: null, name: file.name, kind: photo ? "image" : "video", progress: 0, thumb: null, problem: null }]);
    try {
      if (photo) {
        const r = await uploadPhoto(file, "feed");
        patch(k, { id: r.media.id, progress: 1, thumb: r.preview });
      } else {
        const r = await uploadVideo<{ id: string; thumbnailUrl?: string | null }>(file, (p) => patch(k, { progress: p }));
        patch(k, { id: r.media.id, progress: 1, thumb: r.media.thumbnailUrl ?? null });
      }
    } catch (e) {
      patch(k, { problem: errText(e) });
    }
  };

  const pickFiles = (list: FileList | null) => {
    if (!list) return;
    const room = MAX_FILES - files.length;
    Array.from(list).slice(0, Math.max(0, room)).forEach((f) => void addFile(f));
    if (list.length > room) toast(`Up to ${MAX_FILES} files per instruction.`, "info");
  };

  const fromLibrary = (f: LibraryFile) => {
    if (files.some((x) => x.id === f.id) || files.length >= MAX_FILES) return;
    // R1445: documents are posted from Create; the assistant works with photos and videos.
    if (f.kind === "document") return toast("The assistant works with photos and videos. Post a PDF from Create.", "info");
    const kind = f.kind;
    setFiles((xs) => [...xs, { key: `lib-${f.id}`, id: f.id, name: f.name, kind, progress: 1, thumb: f.thumbnailUrl, problem: null }]);
  };

  const send = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!ready) return;
    setBusy(true);
    key.current ??= newClientKey();
    try {
      let cid = conversationId;
      if (!cid) {
        const r = await agentApi<unknown>("/api/agent/conversations", { method: "POST", json: { title: text.trim().slice(0, 80) } });
        cid = unwrap<{ id: string }>(r, "conversation").id;
      }
      const r = await agentApi<SendResult>(`/api/agent/conversations/${encodeURIComponent(cid)}/messages`, {
        method: "POST",
        json: { text: text.trim(), mediaIds: files.filter((f) => f.id).map((f) => f.id), accountIds: picked, clientKey: key.current },
      });
      key.current = null;
      setText("");
      setFiles([]);
      onSent(r, cid);
    } catch (err) {
      toast(errText(err), "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className={CARD} aria-labelledby="agent-ask">
      <form onSubmit={send}>
        <label id="agent-ask" htmlFor="agent-text" className="text-[15px] font-semibold tracking-tight">What should the agent do?</label>
        <Textarea
          id="agent-text"
          className="mt-3 min-h-[7rem]"
          rows={4}
          maxLength={MAX_TEXT}
          value={text}
          disabled={disabled}
          placeholder="Write captions for this video and schedule it for Friday 6 pm on Instagram and YouTube"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void send();
          }}
        />
        {!text && !disabled && (
          <div className="mt-3 flex flex-wrap gap-2" aria-label="Examples">
            {EXAMPLES.map((x) => (
              <button key={x} type="button" className={cn(SMALL_BTN, "text-left text-muted-foreground")} onClick={() => setText(x)}>{x}</button>
            ))}
          </div>
        )}

        {files.length > 0 && (
          <ul className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2" aria-label="Attached files">
            {files.map((f) => (
              <li key={f.key} className="flex items-center gap-3 rounded-2xl bg-secondary/40 p-2 hairline">
                <span className="grid h-11 w-11 shrink-0 place-items-center overflow-hidden rounded-xl bg-secondary">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  {f.thumb ? <img src={f.thumb} alt="" className="h-full w-full object-cover" /> : <Paperclip className="h-4 w-4 text-muted-foreground" aria-hidden />}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] font-medium">{f.name}</span>
                  <span className={cn("block text-[12px]", f.problem ? "text-destructive" : "text-muted-foreground")}>
                    {f.problem ?? (f.id ? (f.kind === "video" ? "Video ready" : "Photo ready") : `Uploading ${Math.round(f.progress * 100)}%`)}
                  </span>
                </span>
                <button type="button" aria-label={`Remove ${f.name}`} className="grid h-11 w-11 shrink-0 place-items-center rounded-full text-muted-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring [@media(hover:hover)]:hover:bg-secondary" onClick={() => setFiles((xs) => xs.filter((x) => x.key !== f.key))}>
                  <X className="h-4 w-4" aria-hidden />
                </button>
              </li>
            ))}
          </ul>
        )}

        {accounts.length > 0 && (
          <fieldset className="mt-4">
            <legend className="text-[13px] font-medium text-muted-foreground">Accounts (none picked = the agent decides from your instruction)</legend>
            <div className="mt-2 flex flex-wrap gap-2">
              {accounts.map((a) => {
                const chip = accountChip(a);
                const on = picked.includes(a.accountId);
                const name = fmtHandle(a.handle) || a.displayName || platformName(a.platform);
                return (
                  <button
                    key={a.accountId}
                    type="button"
                    aria-pressed={on}
                    disabled={chip.disabled || disabled}
                    title={chip.hint ?? undefined}
                    onClick={() => setPicked((xs) => (on ? xs.filter((x) => x !== a.accountId) : [...xs, a.accountId]))}
                    className={cn(SMALL_BTN, "max-w-full", on && "bg-foreground text-background [@media(hover:hover)]:hover:bg-foreground/90")}
                  >
                    <PlatformGlyph platform={a.platform} className="h-4 w-4" />
                    <span className="min-w-0 truncate">{name}</span>
                    {a.practice && <PracticeTag />}
                    {chip.hint && <span className="sr-only">. {chip.hint}</span>}
                  </button>
                );
              })}
            </div>
            {accounts.some((a) => accountChip(a).hint) && (
              <ul className="mt-2 grid grid-cols-1 gap-0.5 text-[12px] text-muted-foreground">
                {accounts.map((a) => ({ a, c: accountChip(a) })).filter((x) => x.c.hint).map(({ a, c }) => (
                  <li key={a.accountId}>{platformName(a.platform)}{a.handle ? ` ${fmtHandle(a.handle)}` : ""}: {c.hint}</li>
                ))}
              </ul>
            )}
          </fieldset>
        )}

        <div className="mt-4 flex flex-wrap items-center gap-2">
          <input ref={input} type="file" multiple hidden accept={`${acceptAttr(lim)},${PHOTO_ACCEPT}`} onChange={(e) => (pickFiles(e.target.files), (e.target.value = ""))} />
          <button type="button" className={SMALL_BTN} disabled={disabled || files.length >= MAX_FILES} onClick={() => input.current?.click()}>
            <ImagePlus className="h-4 w-4" aria-hidden /> Attach
          </button>
          <button type="button" className={SMALL_BTN} disabled={disabled || files.length >= MAX_FILES} onClick={() => setLibrary(true)}>
            <Library className="h-4 w-4" aria-hidden /> From library
          </button>
          <Button type="submit" variant="lime" size="sm" className="ml-auto" disabled={!ready}>
            <Send className="h-4 w-4" aria-hidden />
            {busy ? "Sending…" : uploading ? "Uploading…" : "Send"}
          </Button>
        </div>
        {disabled && disabledWhy && <p className="mt-2 text-[13px] text-muted-foreground">{disabledWhy}</p>}
      </form>
      <LibraryPicker open={library} onOpenChange={setLibrary} onPick={fromLibrary} chosen={files.map((f) => f.id).filter(Boolean) as string[]} />
    </section>
  );
}

function LibraryPicker({ open, onOpenChange, onPick, chosen }: { open: boolean; onOpenChange: (o: boolean) => void; onPick: (f: LibraryFile) => void; chosen: string[] }) {
  const [view, setView] = useState<LibraryView | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = async (cursor?: string) => {
    setLoading(true);
    try {
      const v = await api<LibraryView>(cursor ? `/api/library?cursor=${encodeURIComponent(cursor)}` : "/api/library");
      setView((old) => (cursor && old ? { ...v, files: [...old.files, ...v.files] } : v));
      setProblem(null);
    } catch (e) {
      setProblem(errText(e));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (open && !view && !loading) void load();
    // load reads the latest state itself; the sheet opening is the only trigger.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  return (
    <Sheet open={open} onOpenChange={onOpenChange} title="Pick from your library">
      <div className="pt-2">
        {problem && <p className="text-sm text-destructive">{problem}</p>}
        {!view && loading && <p className="text-sm text-muted-foreground">Loading your files…</p>}
        {view && view.files.length === 0 && <p className="text-sm text-muted-foreground">No files yet. Attach one instead.</p>}
        <ul className="grid grid-cols-3 gap-2">
          {view?.files.map((f) => {
            const on = chosen.includes(f.id);
            return (
              <li key={f.id}>
                <button type="button" aria-pressed={on} aria-label={`${on ? "Added" : "Add"} ${f.name}`} onClick={() => onPick(f)} className={cn("relative block aspect-square w-full overflow-hidden rounded-2xl bg-secondary hairline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring", on && "ring-2 ring-lime")}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  {f.thumbnailUrl ? <img src={f.thumbnailUrl} alt="" className="h-full w-full object-cover" loading="lazy" /> : <span className="grid h-full place-items-center p-2 text-[12px] text-muted-foreground">{f.name}</span>}
                  <span className="absolute inset-x-0 bottom-0 bg-background/80 px-2 py-1 text-left text-[11px] font-medium">{on ? "Added" : f.kind === "video" ? "Video" : "Photo"}</span>
                </button>
              </li>
            );
          })}
        </ul>
        {view?.nextCursor && (
          <button type="button" className={cn(SMALL_BTN, "mt-3")} disabled={loading} onClick={() => load(view.nextCursor!)}>{loading ? "Loading…" : "Load more"}</button>
        )}
      </div>
    </Sheet>
  );
}
