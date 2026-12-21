"use client";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowUp, Library, Paperclip, Square, X } from "lucide-react";
import { Sheet } from "@/components/shared/Sheet";
import { PlatformGlyph } from "@/components/shared/PlatformIcon";
import { useToast } from "@/components/shared/Toast";
import { api, offerUpgrade } from "@/lib/client/api";
import { acceptAttr, limitsProblem, upgradeFor, uploadVideo, useUploadLimits } from "@/lib/client/upload";
import { looksLikePhoto, PHOTO_ACCEPT, uploadPhoto } from "@/lib/client/image";
import type { LibraryFile, LibraryView } from "@/lib/media/library-core";
import { RUN_LABEL } from "@/lib/agent/state-core";
import type { AccountCapsView, RunView, SendResult } from "@/lib/agent/views";
import { cn } from "@/lib/utils";
import { agentApi, errText, SMALL_BTN } from "./bits";
import { accountChip, enterAction, sendKey, unwrap, type SendKey } from "./agent-core";
import { AccountPicker, accountName } from "./AccountPicker";

const MAX_TEXT = 2000;
const MAX_FILES = 10;
const MAX_HEIGHT = 224;
const ICON_BTN = "grid h-11 w-11 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors duration-menu [@media(hover:hover)]:hover:bg-secondary [@media(hover:hover)]:hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50";

type Attached = { key: string; id: string | null; name: string; kind: "video" | "image"; progress: number; thumb: string | null; problem: string | null };

/**
 * R1554: the chat composer. What the creator asks for: the instruction (grows as they type), files (uploaded here or
 * picked from the library) and the accounts it is about. Sending creates the run on the server with one clientKey per
 * send, so a double tap or a retry after a lost answer makes one run. Stop cancels this chat's running task through
 * the run's own cancel; the page shows only what the server answered.
 */
export function Composer({ accounts, conversationId, disabled, disabledWhy, onSent, onSending, fill, stopRun, onStop }: { accounts: AccountCapsView[]; conversationId: string | null; disabled: boolean; disabledWhy: string | null; onSent: (r: SendResult, conversationId: string, created: boolean) => void; onSending?: (text: string | null) => void; fill?: { text: string; n: number } | null; stopRun?: RunView | null; onStop?: () => void }) {
  const toast = useToast();
  const lim = useUploadLimits();
  const [text, setText] = useState("");
  const [files, setFiles] = useState<Attached[]>([]);
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [library, setLibrary] = useState(false);
  const key = useRef<SendKey | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const area = useRef<HTMLTextAreaElement>(null);

  const uploading = files.some((f) => !f.id && !f.problem);
  const ready = text.trim().length > 0 && !uploading && !busy && !disabled;

  useLayoutEffect(() => {
    const el = area.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, MAX_HEIGHT)}px`;
  }, [text]);

  // A quick-action card fills the box and puts the caret at the end; it never sends by itself.
  useEffect(() => {
    if (!fill) return;
    setText(fill.text.slice(0, MAX_TEXT));
    key.current = null;
    requestAnimationFrame(() => {
      const el = area.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    });
  }, [fill]);

  // Picked accounts that stop being usable (a reconnect, a permission taken away) drop out before the next send.
  useEffect(() => {
    setPicked((xs) => xs.filter((x) => accounts.some((a) => a.accountId === x && !accountChip(a).disabled)));
  }, [accounts]);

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

  const shownConv = useRef(conversationId);
  shownConv.current = conversationId;

  const send = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!ready) return;
    setBusy(true);
    const said = text.trim();
    const k = (key.current = sendKey(key.current, said, conversationId));
    const from = conversationId;
    const created = !conversationId;
    onSending?.(said);
    try {
      let cid = conversationId;
      if (!cid) {
        if (!k.cid) {
          const r = await agentApi<unknown>("/api/agent/conversations", { method: "POST", json: { title: said.slice(0, 80) } });
          k.cid = unwrap<{ id: string }>(r, "conversation").id;
        }
        cid = k.cid;
      }
      const r = await agentApi<SendResult>(`/api/agent/conversations/${encodeURIComponent(cid)}/messages`, {
        method: "POST",
        json: { text: said, mediaIds: files.filter((f) => f.id).map((f) => f.id), accountIds: picked, clientKey: k.key },
      });
      key.current = null;
      // R1554 review N7: one composer serves every chat. Clear it only if it still shows the chat this was sent from,
      // so a late answer never wipes what was typed since in another chat.
      if (shownConv.current === from) {
        setText("");
        setFiles([]);
      }
      onSent(r, cid, created);
    } catch (err) {
      toast(errText(err), "error");
      onSending?.(null);
    } finally {
      setBusy(false);
    }
  };

  const chosen = accounts.filter((a) => picked.includes(a.accountId));

  return (
    <section aria-labelledby="agent-ask" className="glass hairline rounded-[28px] p-2 shadow-[0_18px_40px_-24px_rgb(0_0_0/.45)]">
      <form onSubmit={send}>
        <label id="agent-ask" htmlFor="agent-text" className="sr-only">Message the agent</label>

        {(files.length > 0 || chosen.length > 0) && (
          <div className="flex flex-wrap gap-2 px-2 pt-1">
            {files.length > 0 && (
              <ul className="flex min-w-0 max-w-full flex-wrap gap-2" aria-label="Attached files">
                {files.map((f) => (
                  <li key={f.key} className="flex min-w-0 max-w-full items-center gap-2 rounded-2xl bg-secondary/50 p-1 pr-0 hairline sm:max-w-[16rem]">
                    <span className="grid h-10 w-10 shrink-0 place-items-center overflow-hidden rounded-xl bg-secondary">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      {f.thumb ? <img src={f.thumb} alt="" className="h-full w-full object-cover" /> : <Paperclip className="h-4 w-4 text-muted-foreground" aria-hidden />}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[12px] font-medium">{f.name}</span>
                      <span className={cn("block text-[11px]", f.problem ? "text-destructive" : "text-muted-foreground")}>
                        {f.problem ?? (f.id ? (f.kind === "video" ? "Video ready" : "Photo ready") : `Uploading ${Math.round(f.progress * 100)}%`)}
                      </span>
                    </span>
                    <button type="button" aria-label={`Remove ${f.name}`} className={ICON_BTN} onClick={() => setFiles((xs) => xs.filter((x) => x.key !== f.key))}>
                      <X className="h-4 w-4" aria-hidden />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {chosen.length > 0 && (
              <ul className="flex min-w-0 max-w-full flex-wrap gap-1.5" aria-label="Accounts for this instruction">
                {chosen.map((a) => (
                  <li key={a.accountId} className="flex min-w-0 max-w-full items-center gap-1.5 rounded-full bg-secondary/60 pl-2.5 text-[12px] font-medium hairline">
                    <PlatformGlyph platform={a.platform} className="h-3.5 w-3.5 shrink-0" />
                    <span className="min-w-0 truncate">{accountName(a)}</span>
                    <button type="button" aria-label={`Remove ${accountName(a)}`} className="grid h-9 w-9 touch:h-11 touch:w-11 shrink-0 place-items-center rounded-full text-muted-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring [@media(hover:hover)]:hover:bg-secondary" onClick={() => setPicked((xs) => xs.filter((x) => x !== a.accountId))}>
                      <X className="h-3.5 w-3.5" aria-hidden />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        <textarea
          ref={area}
          id="agent-text"
          rows={1}
          maxLength={MAX_TEXT}
          value={text}
          disabled={disabled}
          placeholder="Tell the agent what you need"
          aria-describedby={disabled && disabledWhy ? "agent-why" : undefined}
          className="block max-h-56 min-h-[52px] w-full resize-none overflow-y-auto bg-transparent px-3 py-3 text-[15px] leading-6 outline-none placeholder:text-muted-foreground disabled:cursor-not-allowed"
          data-lenis-prevent
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            const act = enterAction({ key: e.key, shiftKey: e.shiftKey, ctrlKey: e.ctrlKey, metaKey: e.metaKey, isComposing: e.nativeEvent.isComposing }, window.matchMedia("(pointer: coarse)").matches);
            if (act === "send") {
              e.preventDefault();
              void send();
            }
          }}
        />

        <div className="flex flex-wrap items-center gap-1 px-1">
          <input ref={input} type="file" multiple hidden accept={`${acceptAttr(lim)},${PHOTO_ACCEPT}`} onChange={(e) => (pickFiles(e.target.files), (e.target.value = ""))} />
          <button type="button" className={ICON_BTN} aria-label="Attach a photo or video" title="Attach" disabled={disabled || files.length >= MAX_FILES} onClick={() => input.current?.click()}>
            <Paperclip className="h-5 w-5" aria-hidden />
          </button>
          <button type="button" className={ICON_BTN} aria-label="Pick from your Media Library" title="Media Library" disabled={disabled || files.length >= MAX_FILES} onClick={() => setLibrary(true)}>
            <Library className="h-5 w-5" aria-hidden />
          </button>
          <AccountPicker accounts={accounts} picked={picked} onChange={setPicked} disabled={disabled} />
          <div className="ml-auto flex items-center gap-2">
            {stopRun && onStop && (
              <button type="button" className={cn(SMALL_BTN, "min-h-11")} onClick={onStop} aria-label={`Stop the task. Now: ${RUN_LABEL[stopRun.status]}`}>
                <Square className="h-3.5 w-3.5 fill-current" aria-hidden /> Stop
              </button>
            )}
            <button type="submit" disabled={!ready} aria-label={busy ? "Sending" : uploading ? "Uploading" : "Send"} className="lime-bg grid h-11 w-11 shrink-0 place-items-center rounded-full font-semibold transition-[filter] duration-menu hover:brightness-[1.06] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:[background:hsl(var(--secondary))] disabled:text-muted-foreground">
              {busy ? <span aria-hidden className="h-4 w-4 rounded-full border-2 border-current border-t-transparent motion-safe:animate-spin" /> : <ArrowUp className="h-5 w-5" aria-hidden />}
            </button>
          </div>
        </div>
        {disabled && disabledWhy && <p id="agent-why" className="px-3 pb-1 pt-1 text-[12px] text-muted-foreground">{disabledWhy}</p>}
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
