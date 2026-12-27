"use client";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowUp, AtSign, Library, Mic, Paperclip, Square, X } from "lucide-react";
import { Sheet } from "@/components/shared/Sheet";
import { useToast } from "@/components/shared/Toast";
import { api, offerUpgrade } from "@/lib/client/api";
import { acceptAttr, limitsProblem, upgradeFor, useUploadLimits } from "@/lib/client/upload";
import { uploads } from "@/lib/client/upload-manager";
import { looksLikePhoto, PHOTO_ACCEPT, uploadPhoto } from "@/lib/client/image";
import type { LibraryFile, LibraryView } from "@/lib/media/library-core";
import { RUN_LABEL } from "@/lib/agent/state-core";
import type { AccountCapsView, RunView, SendResult, TaskView } from "@/lib/agent/views";
import { cn } from "@/lib/utils";
import { agentApi, errText, SMALL_BTN, StatusText } from "./bits";
import { enterAction, sendKey, unwrap, type SendKey } from "./agent-core";
import { chatTitle } from "@/lib/agent/title-core";
import { draftKey, readDraft } from "./chat-core";
import { addDictation, expandMentions, finalWords, mentionAt, mentionMatches, pickMention, speechCtor, speechProblem, startMention, type ActiveWork, type Mention, type MentionRange, type SpeechCtor, type SpeechLike, type Suggestion } from "./workspace-core";

const MAX_TEXT = 2000;
const MAX_FILES = 10;
const MAX_HEIGHT = 224;
const ICON_BTN = "grid h-11 w-11 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors duration-menu [@media(hover:hover)]:hover:bg-secondary [@media(hover:hover)]:hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50";

const NO_MENTIONS: Mention[] = [];
const NO_SUGGESTIONS: Suggestion[] = [];

type Attached = { key: string; id: string | null; name: string; kind: "video" | "image"; progress: number; thumb: string | null; problem: string | null };

/**
 * R1554: the chat composer. What the creator asks for: the instruction (grows as they type), files (uploaded here or
 * picked from the library) and the accounts it is about. Sending creates the run on the server with one clientKey per
 * send, so a double tap or a retry after a lost answer makes one run. Stop cancels this chat's running task through
 * the run's own cancel; the page shows only what the server answered.
 *
 * R1566: the line on top says what this chat is in the middle of, with Stop beside it. Suggested actions come from
 * the workspace's real state and only fill the box. "@" names posts, a platform or a batch and is sent as the plain
 * words the agent reads; it is never needed. The microphone is drawn only where the browser can listen.
 *
 * R1572: one calm box. What you type is kept per chat until it is sent (a reload or another chat does not lose it),
 * files can be pasted, Stop ends the wait for an answer, the account scope sits beside the tools and stays for the
 * chat's follow-ups, and a paused agent still takes messages: the one short line on top says changes will wait.
 */
export function Composer({ accounts, conversationId, disabled, disabledWhy, note = null, onSent, onSending, fill, stopRun, onStop, suggested = NO_SUGGESTIONS, onSuggest, mentions = NO_MENTIONS, active = null, onShowActive, stopTask = null, onStopTask, stoppingTask = false, picked, onPicked, onStopped, held = false, scopeLine = null }: { accounts: AccountCapsView[]; conversationId: string | null; disabled: boolean; disabledWhy: string | null; note?: string | null; onSent: (r: SendResult, conversationId: string, created: boolean) => void; onSending?: (text: string | null) => void; fill?: { text: string; n: number } | null; stopRun?: RunView | null; onStop?: () => void; suggested?: Suggestion[]; onSuggest?: (prompt: string) => void; mentions?: Mention[]; active?: ActiveWork | null; onShowActive?: () => void; stopTask?: Pick<TaskView, "statusLabel"> | null; onStopTask?: () => void; stoppingTask?: boolean; picked: string[]; onPicked: (ids: string[] | ((ids: string[]) => string[])) => void; onStopped?: (conversationId: string | null, created: boolean) => void; held?: boolean; scopeLine?: string | null }) {
  const toast = useToast();
  const lim = useUploadLimits();
  const [text, setText] = useState("");
  const [files, setFiles] = useState<Attached[]>([]);
  // R1596: one controller per uploading video; removing the chip, switching chats or leaving cancels the job.
  const ctrls = useRef(new Map<string, AbortController>());
  const stopUpload = (k?: string) => {
    for (const [key, c] of ctrls.current) if (!k || key === k) (c.abort(), ctrls.current.delete(key));
  };
  useEffect(() => () => stopUpload(), []);
  const setPicked = onPicked;
  const [busy, setBusy] = useState(false);
  const waiting = useRef<AbortController | null>(null);
  const [library, setLibrary] = useState(false);
  const key = useRef<SendKey | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const [at, setAt] = useState<MentionRange | null>(null);
  const [hi, setHi] = useState(0);
  const [Speech, setSpeech] = useState<SpeechCtor | null>(null);
  const [listening, setListening] = useState(false);
  const rec = useRef<SpeechLike | null>(null);

  // The mention list is open while the caret sits in an "@word" that is still in the box and something matches it.
  const range = at && !disabled && text.charAt(at.from) === "@" ? at : null;
  const hits = range ? mentionMatches(mentions, range.query) : [];
  const picking = hits.length > 0;
  const shown = Math.min(hi, Math.max(0, hits.length - 1));

  const uploading = files.some((f) => !f.id && !f.problem);
  // held: a quick answer from a card is on its way; one message at a time keeps the replies in order.
  const ready = text.trim().length > 0 && !uploading && !busy && !held && !disabled;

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
    keepDraft(fill.text.slice(0, MAX_TEXT));
    key.current = null;
    requestAnimationFrame(() => {
      const el = area.current;
      if (!el) return;
      // R1574: the composer is always on screen in the workspace; scrolling the page to it only moves the app.
      el.focus({ preventScroll: true });
      el.setSelectionRange(el.value.length, el.value.length);
    });
  }, [fill]);

  // Each chat keeps its own unsent words: opening a chat brings its draft back, typing saves it.
  const draftFor = useRef(conversationId);
  // The chat this composer just made for its first message: opening it is the same conversation, not a switch.
  const adopt = useRef<string | null>(null);
  useEffect(() => {
    const was = draftFor.current;
    draftFor.current = conversationId;
    if (conversationId && was === null && adopt.current === conversationId) {
      // Words typed while it was sending, or kept after Stop, stay in the box and move to the new chat's draft.
      adopt.current = null;
      try {
        const left = localStorage.getItem(draftKey(null));
        localStorage.removeItem(draftKey(null));
        if (left && left.trim()) localStorage.setItem(draftKey(conversationId), left);
      } catch {
        /* storage is blocked: the box still holds the words */
      }
      return;
    }
    adopt.current = null;
    try {
      setText(readDraft(localStorage.getItem(draftKey(conversationId)), MAX_TEXT));
    } catch {
      setText("");
    }
    // Attachments belong to the chat they were added in; switching chats starts with none.
    stopUpload();
    setFiles([]);
  }, [conversationId]);
  const keepDraft = (value: string) => {
    try {
      const k = draftKey(draftFor.current);
      if (value.trim()) localStorage.setItem(k, value);
      else localStorage.removeItem(k);
    } catch {
      /* private mode: the draft lasts while the page is open */
    }
  };

  // R1574: picked accounts that are gone (disconnected and removed) drop out before the next send. One the agent may
  // not act on stays: the pick only narrows the chat, and the bar says the agent isn't allowed there.
  useEffect(() => {
    setPicked((xs) => {
      const kept = xs.filter((x) => accounts.some((a) => a.accountId === x));
      return kept.length === xs.length ? xs : kept;
    });
  }, [accounts]);

  // Voice input exists only where the browser has speech recognition; anywhere else there is no button at all.
  useEffect(() => {
    setSpeech(() => speechCtor(window));
    return () => rec.current?.abort();
  }, []);
  useEffect(() => {
    if (disabled) rec.current?.abort();
  }, [disabled]);

  const dictate = () => {
    if (rec.current) return rec.current.stop();
    if (!Speech) return;
    const r = new Speech();
    r.lang = navigator.language || "en-US";
    r.continuous = false;
    r.interimResults = false;
    r.onresult = (e) => {
      const said = finalWords(e);
      if (said) setText((t) => {
        const next = addDictation(t, said, MAX_TEXT);
        keepDraft(next);
        return next;
      });
    };
    r.onerror = (e) => {
      const why = speechProblem(e.error);
      if (why) toast(why, "error");
    };
    r.onend = () => {
      rec.current = null;
      setListening(false);
    };
    try {
      r.start();
      rec.current = r;
      setListening(true);
    } catch {
      toast("Voice input could not start. Try again, or type instead.", "error");
    }
  };

  const caretTo = (pos: number) =>
    requestAnimationFrame(() => {
      const el = area.current;
      if (!el) return;
      el.focus({ preventScroll: true });
      el.setSelectionRange(pos, pos);
    });
  // Every edit and caret move reads the "@word" under the caret again.
  const track = (el: HTMLTextAreaElement) => {
    const next = mentionAt(el.value, el.selectionStart ?? el.value.length);
    if (next?.query !== at?.query || next?.from !== at?.from) setHi(0);
    setAt(next);
  };
  const pick = (m: Mention) => {
    if (!range) return;
    const r = pickMention(text, range, m);
    setText(r.text.slice(0, MAX_TEXT));
    keepDraft(r.text.slice(0, MAX_TEXT));
    setAt(null);
    if (!r.library) return void caretTo(Math.min(r.caret, MAX_TEXT));
    if (files.length >= MAX_FILES) toast(`Up to ${MAX_FILES} files per instruction.`, "info");
    else setLibrary(true);
  };
  const openMentions = () => {
    const el = area.current;
    if (!el) return;
    const r = startMention(text, el.selectionStart ?? text.length, MAX_TEXT);
    setText(r.text);
    setAt(mentionAt(r.text, r.caret));
    setHi(0);
    caretTo(r.caret);
  };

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
        const ctrl = new AbortController();
        ctrls.current.set(k, ctrl);
        try {
          const r = await uploads().upload<{ id: string; thumbnailUrl?: string | null }>(file, (p) => patch(k, { progress: p }), ctrl.signal, { source: "agent", cancelOnAbort: true });
          patch(k, { id: r.media.id, progress: 1, thumb: r.media.thumbnailUrl ?? null });
        } finally {
          if (ctrls.current.get(k) === ctrl) ctrls.current.delete(k);
        }
      }
    } catch (e) {
      // A cancelled upload is not an error: its chip is already gone.
      if ((e as Error)?.name === "AbortError") return;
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
    setAt(null);
    // A mention goes out as the plain words the agent already reads, so it is the same filter as typing it out.
    const sent = text;
    const sentFiles = new Set(files.map((f) => f.key));
    const said = expandMentions(text.trim(), mentions).slice(0, MAX_TEXT);
    const k = (key.current = sendKey(key.current, said, conversationId));
    const from = conversationId;
    const created = !conversationId;
    const ctl = (waiting.current = new AbortController());
    onSending?.(said);
    try {
      let cid = conversationId;
      if (!cid) {
        if (!k.cid) {
          const r = await agentApi<unknown>("/api/agent/conversations", { method: "POST", json: { title: chatTitle(said), accountIds: picked }, signal: ctl.signal });
          k.cid = unwrap<{ id: string }>(r, "conversation").id;
        }
        if (shownConv.current === null) adopt.current = k.cid;
        cid = k.cid;
      }
      const r = await agentApi<SendResult>(`/api/agent/conversations/${encodeURIComponent(cid)}/messages`, {
        method: "POST",
        json: { text: said, mediaIds: files.filter((f) => f.id).map((f) => f.id), accountIds: picked, clientKey: k.key },
        signal: ctl.signal,
      });
      key.current = null;
      try {
        // Only the draft that went out is removed; words typed while it was sending stay saved.
        const kept = localStorage.getItem(draftKey(from));
        if (kept === null || kept.trim() === sent.trim()) localStorage.removeItem(draftKey(from));
      } catch {
        /* nothing was saved */
      }
      // R1554 review N7: one composer serves every chat. Clear it only if it still shows the chat this was sent from,
      // so a late answer never wipes what was typed since in another chat.
      if (shownConv.current === from) {
        setText((t) => (t === sent ? "" : t));
        // Only what went out leaves; a file added while it was sending stays for the next message.
        setFiles((xs) => xs.filter((f) => !sentFiles.has(f.key)));
      }
      onSent(r, cid, created);
    } catch (err) {
      // Stop: the words stay in the box; whatever the server already took shows when the chat is read again.
      if (ctl.signal.aborted) {
        // The chat made for it opens next: the same words sent again there reuse this key, so the server keeps one copy.
        if (k.cid && created) key.current = { ...k, chat: k.cid };
        onStopped?.(k.cid ?? from, created);
      }
      else toast(errText(err), "error");
      onSending?.(null);
    } finally {
      if (waiting.current === ctl) waiting.current = null;
      setBusy(false);
    }
  };
  const stopWaiting = () => waiting.current?.abort();

  const chips = !disabled && onSuggest && !active && !text.trim() && files.length === 0 ? suggested : [];

  return (
    <section aria-labelledby="agent-ask" className="glass hairline rounded-[28px] p-2 shadow-[0_18px_40px_-24px_rgb(0_0_0/.45)]">
      <form onSubmit={send}>
        <label id="agent-ask" htmlFor="agent-text" className="sr-only">Message the agent</label>

        {!active && !stopRun && !stopTask && (disabled ? disabledWhy : note) && (
          <p id="agent-why" className="flex min-w-0 items-center gap-2 px-3 pb-0.5 pt-1.5 text-[12px] text-muted-foreground" data-agent-note>
            <span aria-hidden className="h-1.5 w-1.5 shrink-0 rounded-full bg-muted-foreground/60" />
            <span className="min-w-0 [overflow-wrap:anywhere]">{disabled ? disabledWhy : note}</span>
          </p>
        )}

        {(active || stopRun || stopTask) && (
          <div role="group" aria-label="Active task" className="flex min-w-0 items-center gap-2 px-2 pb-1 pt-1 text-[13px]">
            {active && <StatusText tone={active.tone} label={active.label} className="shrink-0" />}
            {active?.line && <span className="min-w-0 flex-1 truncate text-muted-foreground">{active.line}</span>}
            <span className="ml-auto flex shrink-0 items-center gap-2">
              {active && onShowActive && (
                <button type="button" className={cn(SMALL_BTN, "min-h-11")} onClick={onShowActive} aria-label={`Show the task in the chat. Now: ${active.label}`}>View</button>
              )}
              {stopRun && onStop && (
                <button type="button" className={cn(SMALL_BTN, "min-h-11")} onClick={onStop} aria-label={`Stop the task. Now: ${RUN_LABEL[stopRun.status]}`}>
                  <Square className="h-3.5 w-3.5 fill-current" aria-hidden /> Stop
                </button>
              )}
              {!stopRun && stopTask && onStopTask && (
                <button type="button" className={cn(SMALL_BTN, "min-h-11")} disabled={stoppingTask} onClick={onStopTask} aria-label={`Stop the change. Now: ${stopTask.statusLabel}`}>
                  <Square className="h-3.5 w-3.5 fill-current" aria-hidden /> {stoppingTask ? "Stopping…" : "Stop"}
                </button>
              )}
            </span>
          </div>
        )}

        {chips.length > 0 && (
          <ul aria-label="Suggested actions" className="flex gap-2 overflow-x-auto overscroll-x-contain px-2 pb-1 pt-1 [scrollbar-width:none] sm:flex-wrap sm:overflow-visible">
            {chips.map((c) => (
              <li key={c.id} className="shrink-0">
                <button type="button" className={cn(SMALL_BTN, "whitespace-nowrap")} onClick={() => onSuggest?.(c.prompt)}>{c.label}</button>
              </li>
            ))}
          </ul>
        )}

        {files.length > 0 && (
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
                    <button type="button" aria-label={`Remove ${f.name}`} className={ICON_BTN} onClick={() => (stopUpload(f.key), setFiles((xs) => xs.filter((x) => x.key !== f.key)))}>
                      <X className="h-4 w-4" aria-hidden />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        <div className="relative">
          {picking && (
            <ul id="agent-mentions" role="listbox" aria-label="Mentions" data-lenis-prevent className="absolute inset-x-1 bottom-full z-30 mb-2 max-h-[min(18rem,40dvh)] overflow-y-auto overscroll-contain rounded-[20px] bg-card p-1 shadow-[0_18px_40px_-20px_rgb(0_0_0/.5)] hairline motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-bottom-1 motion-safe:duration-150 sm:right-auto sm:w-[22rem]">
              {hits.map((m, i) => (
                <li key={m.token} id={`agent-mention-${i}`} role="option" aria-selected={i === shown} onMouseDown={(e) => e.preventDefault()} onMouseEnter={() => setHi(i)} onClick={() => pick(m)} className={cn("flex min-h-11 cursor-pointer items-center gap-3 rounded-2xl px-3 text-[13px]", i === shown ? "bg-foreground text-background" : "text-foreground")}>
                  <span className="min-w-0 flex-1 truncate font-medium">{m.label}</span>
                  <span className={cn("shrink-0 text-[12px]", i === shown ? "opacity-80" : "text-muted-foreground")}>{m.hint}</span>
                </li>
              ))}
            </ul>
          )}
          <p className="sr-only" role="status">{picking ? `${hits.length === 1 ? "1 mention" : `${hits.length} mentions`}. Up and down arrows to move, Enter to pick, Escape to close.` : listening ? "Listening" : ""}</p>
          <textarea
            ref={area}
            id="agent-text"
            rows={1}
            maxLength={MAX_TEXT}
            value={text}
            disabled={disabled}
            placeholder="Ask Outlly to do something..."
            aria-describedby={(disabled ? disabledWhy : note) && !active && !stopRun && !stopTask ? "agent-why" : undefined}
            aria-autocomplete="list"
            aria-haspopup="listbox"
            aria-controls={picking ? "agent-mentions" : undefined}
            aria-activedescendant={picking ? `agent-mention-${shown}` : undefined}
            className="block max-h-[min(14rem,calc(var(--vvh,100dvh)*0.32))] min-h-[52px] w-full resize-none overflow-y-auto bg-transparent px-3 py-3 text-[15px] leading-6 outline-none placeholder:text-muted-foreground disabled:cursor-not-allowed"
            data-lenis-prevent
            onChange={(e) => (setText(e.target.value), keepDraft(e.target.value), track(e.target))}
            onPaste={(e) => {
              const pasted = e.clipboardData?.files;
              // Copied text that also carries an image (a web page, a document) pastes as text.
              if (e.clipboardData?.getData("text/plain")) return;
              if (!pasted || pasted.length === 0 || disabled || files.length >= MAX_FILES) return;
              e.preventDefault();
              pickFiles(pasted);
            }}
            onSelect={(e) => track(e.currentTarget)}
            onBlur={() => setAt(null)}
            onKeyDown={(e) => {
              if (picking) {
                if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                  e.preventDefault();
                  return setHi((shown + (e.key === "ArrowDown" ? 1 : hits.length - 1)) % hits.length);
                }
                if ((e.key === "Enter" || (e.key === "Tab" && !e.shiftKey)) && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                  e.preventDefault();
                  return pick(hits[shown]!);
                }
                if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  return setAt(null);
                }
              }
              // R1574: Safari reports the Enter that ends an IME composition as keyCode 229 with isComposing already false.
              const act = enterAction({ key: e.key, shiftKey: e.shiftKey, ctrlKey: e.ctrlKey, metaKey: e.metaKey, isComposing: e.nativeEvent.isComposing || e.keyCode === 229 }, window.matchMedia("(pointer: coarse)").matches);
              if (act === "send") {
                e.preventDefault();
                void send();
              }
            }}
          />
        </div>

        <div className="flex min-w-0 items-center gap-1 px-1">
          <input ref={input} type="file" multiple hidden accept={`${acceptAttr(lim)},${PHOTO_ACCEPT}`} onChange={(e) => (pickFiles(e.target.files), (e.target.value = ""))} />
          <button type="button" className={ICON_BTN} aria-label="Attach a photo or video" title="Attach" disabled={disabled || files.length >= MAX_FILES} onClick={() => input.current?.click()}>
            <Paperclip className="h-5 w-5" aria-hidden />
          </button>
          <button type="button" className={ICON_BTN} aria-label="Pick from your Media Library" title="Media Library" disabled={disabled || files.length >= MAX_FILES} onClick={() => setLibrary(true)}>
            <Library className="h-5 w-5" aria-hidden />
          </button>
          <button type="button" className={ICON_BTN} aria-label="Mention posts, a platform or a batch" title="Mention" disabled={disabled} onClick={openMentions}>
            <AtSign className="h-5 w-5" aria-hidden />
          </button>
          {Speech && (
            <button type="button" className={cn(ICON_BTN, listening && "bg-foreground text-background [@media(hover:hover)]:hover:bg-foreground [@media(hover:hover)]:hover:text-background")} aria-pressed={listening} aria-label={listening ? "Stop dictating" : "Dictate your message"} title={listening ? "Stop dictating" : "Dictate"} disabled={disabled} onClick={dictate}>
              <Mic className="h-5 w-5" aria-hidden />
            </button>
          )}
          {/* R1574: the accounts are chosen in the control bar; here only the compact summary. */}
          {scopeLine && (
            <span className="min-w-0 truncate px-1.5 text-[12px] text-muted-foreground" data-agent-scope-line>
              {scopeLine}
            </span>
          )}
          <div className="ml-auto flex shrink-0 items-center gap-2">
            {busy ? (
              <button type="button" onClick={stopWaiting} aria-label="Stop waiting for the answer" title="Stop" className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-foreground text-background transition-opacity duration-menu [@media(hover:hover)]:hover:opacity-90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring" data-agent-stop-send>
                <Square className="h-4 w-4 fill-current" aria-hidden />
              </button>
            ) : (
              // R1574: a tap on Send leaves the focus in the box, so an open phone keyboard stays up for the next message.
              <button type="submit" disabled={!ready} aria-label={uploading ? "Uploading" : "Send"} onMouseDown={(e) => e.preventDefault()} className="lime-bg grid h-11 w-11 shrink-0 place-items-center rounded-full font-semibold transition-[filter] duration-menu hover:brightness-[1.06] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:[background:hsl(var(--secondary))] disabled:text-muted-foreground">
                <ArrowUp className="h-5 w-5" aria-hidden />
              </button>
            )}
          </div>
        </div>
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
