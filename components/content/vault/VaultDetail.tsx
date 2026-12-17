"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AlertTriangle, Check, Copy, Download, ExternalLink, FileDown, Loader2 } from "lucide-react";
import { PostModal } from "@/components/posts/PostModal";
import { Button } from "@/components/ui/button";
import { PlatformOrb } from "@/components/shared/PlatformIcon";
import { AccountAvatar } from "@/components/settings/AccountAvatar";
import { useToast } from "@/components/shared/Toast";
import { api, ApiError } from "@/lib/client/api";
import { PLATFORM_META } from "@/lib/domain";
import { cn, compact, formatDuration } from "@/lib/utils";
import type { DuplicateWarning, VaultItem } from "@/lib/vault/core";
import type { DownloadResult, HistoryEvent, ItemDetail, RepublishResult, VaultFile } from "@/lib/vault/actions";
import { AVAILABILITY_WORD, DATE_WORD, MEDIA_WORD, SOURCE_WORD, STATUS_WORD, draftWord, handleOf, metricBits } from "@/lib/vault/view";
import { MEDIA_ICON, VaultThumb, VaultBadge } from "./parts";

const FOCUS = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";

export type DetailFocus = "download" | "republish" | null;

/** Hands a file to the browser as a download (the route answers with an attachment, so the page stays put). */
function save(url: string, name?: string) {
  const a = document.createElement("a");
  a.href = url;
  if (name) a.download = name;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
}

const bytes = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`);

/**
 * R1495: one vault item. What it is and where it came from, whether its original file can be had (and why not), the
 * rights confirmation, Download / Save original / Copy caption, and Republish: a draft in the normal composer for the
 * accounts picked, with each one's fit and any duplicate warning. Nothing is published from here.
 * R1502: it opens in the centred post window (was a side panel): the picture and what it is on the left, the
 * actions and history on the right from 768px, one column below that and full screen on a phone.
 */
export function VaultDetail({ itemKey, card, focus, onClose, onChanged, day, time }: { itemKey: string | null; card: VaultItem | null; focus: DetailFocus; onClose: () => void; onChanged: () => void; day: (iso: string) => string; time: (iso: string) => string }) {
  const toast = useToast();
  const router = useRouter();
  const [detail, setDetail] = useState<ItemDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [history, setHistory] = useState<HistoryEvent[] | null>(null);
  const [rights, setRights] = useState(false);
  const [rightsNeeded, setRightsNeeded] = useState(false);
  const [busy, setBusy] = useState<"original" | "save_original" | "caption" | "txt" | "republish" | null>(null);
  const [files, setFiles] = useState<VaultFile[] | null>(null);
  const [fileNote, setFileNote] = useState<string | null>(null);
  const [dests, setDests] = useState<string[]>([]);
  const [warnings, setWarnings] = useState<DuplicateWarning[] | null>(null);
  const [repError, setRepError] = useState<string | null>(null);
  const rightsRef = useRef<HTMLInputElement>(null);
  const seq = useRef(0);

  const load = async (key: string) => {
    const mine = ++seq.current;
    try {
      const [d, h] = await Promise.all([api<ItemDetail>(`/api/content-library/${encodeURIComponent(key)}`), api<{ events: HistoryEvent[] }>(`/api/content-library/${encodeURIComponent(key)}/history`).catch(() => null)]);
      if (seq.current !== mine) return;
      setDetail(d);
      setHistory(h?.events ?? null);
    } catch (e) {
      if (seq.current === mine) setError(e instanceof ApiError ? e.message : "This item didn't load. Try again in a moment.");
    }
  };

  useEffect(() => {
    // Closing keeps what is on screen, so the window fades out with it; opening one starts clean.
    if (!itemKey) return;
    setDetail(null);
    setError(null);
    setHistory(null);
    setRights(false);
    setRightsNeeded(false);
    setFiles(null);
    setFileNote(null);
    setDests([]);
    setWarnings(null);
    setRepError(null);
    void load(itemKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [itemKey]);

  useEffect(() => {
    if (!detail || !focus) return;
    document.getElementById(`vault-${focus}`)?.scrollIntoView({ block: "start", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  }, [detail, focus]);

  const item = detail?.item ?? card;
  const external = item?.source === "external";
  const name = item?.title?.trim() || item?.caption?.split("\n")[0]?.trim() || (item ? MEDIA_WORD[item.mediaType] : "Item");

  /** Imported posts are reused only once the person says they may. */
  const needRights = () => {
    if (!external || rights) return false;
    setRightsNeeded(true);
    rightsRef.current?.focus();
    return true;
  };

  const download = async (kind: "original" | "save_original") => {
    if (!itemKey || needRights()) return;
    setBusy(kind);
    setFileNote(null);
    try {
      const r = await api<DownloadResult>(`/api/content-library/${encodeURIComponent(itemKey)}/download`, { method: "POST", json: { kind, rights: external ? rights : undefined } });
      if (r.status === "unavailable") {
        setFileNote(r.reason);
      } else if (r.files) {
        const got = r.files;
        setFiles(got);
        if (kind === "original" && got.length === 1) save(got[0].url, got[0].name);
        if (kind === "save_original") toast(got.length === 1 ? "Original saved to Outlly." : `${got.length} originals saved to Outlly.`, "ok");
      }
      onChanged();
      void load(itemKey);
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 402)) setFileNote(e instanceof ApiError ? e.message : "The file didn't come through. Try again in a minute.");
    } finally {
      setBusy(null);
    }
  };

  const caption = async (as: "copy" | "txt") => {
    if (!itemKey) return;
    setBusy(as === "copy" ? "caption" : "txt");
    try {
      const r = await api<DownloadResult>(`/api/content-library/${encodeURIComponent(itemKey)}/download`, { method: "POST", json: { kind: "caption", rights: external ? rights : undefined } });
      const text = r.text;
      if (!text) return;
      if (as === "copy") {
        await navigator.clipboard.writeText(text);
        toast("Caption copied.", "ok");
      } else {
        const url = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
        save(url, r.filename ?? "caption.txt");
        setTimeout(() => URL.revokeObjectURL(url), 10_000);
      }
      void load(itemKey);
    } catch (e) {
      toast(e instanceof ApiError ? e.message : "The caption didn't copy. Try again.", "error");
    } finally {
      setBusy(null);
    }
  };

  const republish = async (ack: boolean) => {
    if (!itemKey || !dests.length || needRights()) return;
    setBusy("republish");
    setRepError(null);
    try {
      const r = await api<RepublishResult>(`/api/content-library/${encodeURIComponent(itemKey)}/republish`, { method: "POST", json: { accountIds: dests, rights: external ? rights : undefined, ack } });
      setWarnings(null);
      onChanged();
      toast(draftWord(r.drafts[0].accountIds.length), "ok");
      router.push(r.drafts[0].href);
    } catch (e) {
      if (e instanceof ApiError && e.code === "DUPLICATE" && Array.isArray(e.data?.warnings)) setWarnings(e.data.warnings as DuplicateWarning[]);
      else if (!(e instanceof ApiError && e.status === 402)) setRepError(e instanceof ApiError ? e.message : "The draft wasn't made. Try again in a moment.");
    } finally {
      setBusy(null);
    }
  };

  const destName = (id: string) => {
    const d = detail?.destinations.find((x) => x.id === id);
    return d ? `${d.displayName?.trim() || d.username} on ${PLATFORM_META[d.platform].name}` : "that account";
  };

  const stored = item?.availability === "stored";
  const canSave = !!detail?.source?.canSave;
  const noFile = item?.mediaType === "text" || item?.availability === "unavailable";
  const status = item ? STATUS_WORD[item.status] : null;
  const metrics = item ? metricBits(item, compact) : [];

  const Icon = MEDIA_ICON[item?.mediaType ?? "image"];

  return (
    <PostModal
      open={!!itemKey}
      onClose={onClose}
      width="lg"
      icon={<Icon />}
      title={name.length > 60 ? `${name.slice(0, 57)}...` : name}
      subtitle={item ? `${SOURCE_WORD[item.source]} · ${MEDIA_WORD[item.mediaType]}` : undefined}
      badge={status ? <VaultBadge label={status.label} tone={status.tone} /> : undefined}
    >
      <div data-vault-detail className="grid gap-6 md:grid-cols-[minmax(0,18rem)_minmax(0,1fr)] md:items-start md:gap-8">
        {error && (
          <p role="alert" className="text-sm text-destructive md:col-span-2">
            {error}
          </p>
        )}
        {item && (
          <>
            <div data-vault-detail-about className="grid min-w-0 gap-5">
              <div className="overflow-hidden rounded-[22px] bg-secondary/60 hairline">
                <VaultThumb item={item} className="aspect-[4/5] max-h-[46dvh] w-full" contain />
              </div>

              <section aria-label="About this item" className="grid gap-2 text-sm">
                <span className="justify-self-start rounded-full px-2.5 py-1 text-xs font-medium hairline">{AVAILABILITY_WORD[item.availability]}</span>
                {item.accounts.length > 0 && (
                  <ul className="grid gap-1.5">
                    {item.accounts.map((a, i) => (
                      <li key={`${a.id}-${i}`} className="flex items-center gap-2">
                        <PlatformOrb platform={a.platform} size={22} />
                        <span className="font-medium">{handleOf({ username: a.label })}</span>
                        <span className="text-muted-foreground">on {PLATFORM_META[a.platform].name}</span>
                        {a.state !== "connected" && <span className="text-[12px] text-muted-foreground">({a.state === "removed" ? "removed from Outlly" : a.state === "disconnected" ? "disconnected" : "needs reconnecting"})</span>}
                      </li>
                    ))}
                  </ul>
                )}
                {item.date && (
                  <p className="text-muted-foreground">
                    {DATE_WORD[item.dateKind]} {time(item.date)}
                  </p>
                )}
                {metrics.length > 0 && <p className="tabular text-muted-foreground">{metrics.join(" · ")}</p>}
                {(item.durationSec || (item.width && item.height)) && (
                  <p className="tabular text-muted-foreground">
                    {[item.durationSec ? formatDuration(item.durationSec) : null, item.width && item.height ? `${item.width} × ${item.height}` : null].filter(Boolean).join(" · ")}
                  </p>
                )}
                {item.url && (
                  <a href={item.url} target="_blank" rel="noopener noreferrer" className={cn("inline-flex min-h-11 items-center gap-1.5 self-start rounded-full font-medium underline underline-offset-4", FOCUS)}>
                    Open on {PLATFORM_META[item.platforms[0]]?.name ?? "the platform"} <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                  </a>
                )}
                {item.caption && <p className="whitespace-pre-wrap break-words rounded-2xl bg-secondary/40 p-3 text-[14px] leading-relaxed">{item.caption}</p>}
              </section>
            </div>

            <div data-vault-detail-actions className="grid min-w-0 gap-6">
              {external && (
                <label className={cn("flex min-h-11 cursor-pointer items-start gap-3 rounded-2xl p-3 hairline has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-ring", rightsNeeded && !rights && "ring-2 ring-warning")}>
                  <input ref={rightsRef} type="checkbox" checked={rights} onChange={(e) => setRights(e.target.checked)} className="mt-0.5 h-5 w-5 shrink-0 accent-[hsl(var(--lime))]" aria-describedby="vault-rights-note" />
                  <span className="text-sm">
                    <span className="font-medium">I own this content or have the rights to reuse it.</span>
                    <span id="vault-rights-note" className={cn("mt-0.5 block text-[13px]", rightsNeeded && !rights ? "text-warning-ink" : "text-muted-foreground")}>
                      {rightsNeeded && !rights ? "Tick this first to save, download or republish it." : "Needed before saving, downloading or republishing a post Outlly didn't publish."}
                    </span>
                  </span>
                </label>
              )}

              <section id="vault-download" aria-labelledby="vault-download-h" className="grid gap-3 scroll-mt-4">
                <h3 id="vault-download-h" className="text-[15px] font-semibold">
                  Download
                </h3>
                {noFile && item.mediaType !== "text" && <p className="text-sm text-muted-foreground">{item.availabilityReason ?? detail?.source?.rule.note ?? "There is no original file for this one."}</p>}
                {external && !stored && !noFile && detail?.source && <p className="text-[13px] text-muted-foreground">{detail.source.rule.note}</p>}
                <div className="flex flex-wrap gap-2">
                  {!noFile && (stored || canSave || !detail) && (
                    <Button variant="lime" disabled={!!busy || !detail} onClick={() => void download("original")} className="min-h-11">
                      {busy === "original" ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <Download className="h-4 w-4" aria-hidden="true" />}
                      {busy === "original" ? (stored ? "Getting the file..." : "Saving the original...") : stored ? "Download original" : "Save and download original"}
                    </Button>
                  )}
                  {external && canSave && (
                    <Button variant="outline" disabled={!!busy} onClick={() => void download("save_original")} className="min-h-11">
                      {busy === "save_original" ? "Saving..." : "Save to Outlly only"}
                    </Button>
                  )}
                  {(item.caption || item.title) && (
                    <>
                      <Button variant="outline" disabled={!!busy} onClick={() => void caption("copy")} className="min-h-11">
                        <Copy className="h-4 w-4" aria-hidden="true" /> {busy === "caption" ? "Copying..." : "Copy caption"}
                      </Button>
                      <Button variant="ghost" disabled={!!busy} onClick={() => void caption("txt")} className="min-h-11">
                        <FileDown className="h-4 w-4" aria-hidden="true" /> Caption as .txt
                      </Button>
                    </>
                  )}
                </div>
                {external && !stored && detail?.source && !canSave && !noFile && detail.source.accountState !== "connected" && (
                  <p className="text-[13px] text-muted-foreground">
                    {detail.source.accountState === "removed" ? "The account this came from was removed from Outlly, so the platform won't hand over the file." : "Reconnect the account it came from to save the original."}{" "}
                    {detail.source.accountState !== "removed" && (
                      <Link href="/accounts" className={cn("font-medium text-foreground underline underline-offset-4", FOCUS)}>
                        Open Accounts
                      </Link>
                    )}
                  </p>
                )}
                {fileNote && (
                  <p role="alert" className="text-sm text-warning-ink">
                    {fileNote}
                  </p>
                )}
                {files && files.length > 1 && (
                  <ul className="grid gap-1.5" aria-label="Files">
                    {files.map((f, i) => (
                      <li key={f.id}>
                        <a href={f.url} download={f.name} className={cn("flex min-h-11 items-center gap-3 rounded-2xl px-3 hairline hover:bg-secondary/60", FOCUS)}>
                          <Download className="h-4 w-4 shrink-0" aria-hidden="true" />
                          <span className="min-w-0 flex-1 truncate text-sm">
                            {i + 1}. {f.name}
                          </span>
                          <span className="tabular text-[13px] text-muted-foreground">{bytes(f.bytes)}</span>
                        </a>
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              <section id="vault-republish" aria-labelledby="vault-republish-h" className="grid gap-3 scroll-mt-4">
                <div>
                  <h3 id="vault-republish-h" className="text-[15px] font-semibold">
                    Republish
                  </h3>
                  <p className="mt-0.5 text-[13px] text-muted-foreground">Makes a draft in the composer. Nothing is posted until you publish or schedule it there.</p>
                </div>
                {!detail ? (
                  <p className="flex items-center gap-2 text-sm text-muted-foreground">
                    <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden="true" /> Checking where it fits...
                  </p>
                ) : detail.destinations.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    There is no account here you can post to.{" "}
                    <Link href="/accounts" className={cn("font-medium text-foreground underline underline-offset-4", FOCUS)}>
                      Connect one
                    </Link>
                  </p>
                ) : (
                  <fieldset className="grid gap-1.5">
                    <legend className="sr-only">Post it to</legend>
                    {detail.destinations.map((d) => {
                      const off = d.compat.level === "error";
                      const first = d.compat.checks.find((c) => c.level !== "ok");
                      const nm = d.displayName?.trim() || d.username;
                      return (
                        <label key={d.id} data-vault-dest={d.id} className={cn("flex min-h-11 items-start gap-3 rounded-2xl px-3 py-2.5 hairline has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-ring", off ? "cursor-not-allowed opacity-70" : "cursor-pointer hover:bg-secondary/60")}>
                          <input type="checkbox" disabled={off} checked={dests.includes(d.id)} onChange={(e) => setDests((cur) => (e.target.checked ? [...cur, d.id] : cur.filter((x) => x !== d.id)))} className="mt-2 h-5 w-5 shrink-0 accent-[hsl(var(--lime))]" />
                          <span className="relative mt-0.5 shrink-0">
                            <AccountAvatar src={d.avatar} name={nm} className="h-8 w-8" />
                            <span className="absolute -bottom-1 -right-1">
                              <PlatformOrb platform={d.platform} size={16} ring />
                            </span>
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-sm font-medium">
                              {nm} <span className="font-normal text-muted-foreground">on {PLATFORM_META[d.platform].name}</span>
                            </span>
                            <span className={cn("mt-0.5 flex items-start gap-1 text-[13px]", d.compat.level === "error" ? "text-destructive" : d.compat.level === "warning" ? "text-warning-ink" : "text-muted-foreground")}>
                              {d.compat.level === "ok" ? <Check className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" /> : <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />}
                              {first?.text ?? d.compat.checks[0]?.text}
                              {d.compat.level === "warning" && d.compat.checks.filter((c) => c.level !== "ok").length > 1 ? ` (+${d.compat.checks.filter((c) => c.level !== "ok").length - 1} more in the composer)` : ""}
                            </span>
                            {d.warnings.map((w) => (
                              <span key={w.reason} className="mt-0.5 block text-[13px] text-warning-ink">
                                {w.text}
                              </span>
                            ))}
                          </span>
                        </label>
                      );
                    })}
                  </fieldset>
                )}
                {warnings && (
                  <div role="alert" className="grid gap-2 rounded-2xl bg-warning/10 p-3 text-sm">
                    <p className="font-medium">Some of these accounts may get a second copy:</p>
                    <ul className="grid gap-1 text-[13px]">
                      {warnings.map((w) => (
                        <li key={`${w.accountId}-${w.reason}`}>
                          <span className="font-medium">{destName(w.accountId)}:</span> {w.text}
                        </li>
                      ))}
                    </ul>
                    <div className="flex flex-wrap gap-2">
                      <Button variant="lime" disabled={!!busy} onClick={() => void republish(true)} className="min-h-11">
                        {busy === "republish" ? "Making the draft..." : "Make the draft anyway"}
                      </Button>
                      <Button variant="ghost" disabled={!!busy} onClick={() => setWarnings(null)} className="min-h-11">
                        Go back
                      </Button>
                    </div>
                  </div>
                )}
                {repError && (
                  <p role="alert" className="text-sm text-destructive">
                    {repError}
                  </p>
                )}
                {detail && detail.destinations.length > 0 && !warnings && (
                  <Button variant="lime" size="lg" disabled={!!busy || !dests.length} onClick={() => void republish(false)} className="w-full">
                    {busy === "republish" ? "Making the draft..." : dests.length ? `Make a draft for ${dests.length} ${dests.length === 1 ? "account" : "accounts"}` : "Pick accounts to post it to"}
                  </Button>
                )}
              </section>

              <section aria-labelledby="vault-history-h" className="grid gap-2">
                <h3 id="vault-history-h" className="text-[15px] font-semibold">
                  History
                </h3>
                {history === null ? (
                  <p className="text-sm text-muted-foreground">{detail ? "History didn't load." : "Loading..."}</p>
                ) : (
                  <ol className="grid gap-2">
                    {history.map((h, i) => (
                      <li key={`${h.at}-${i}`} className="flex gap-3 text-sm">
                        <span className="tabular w-28 shrink-0 text-[13px] text-muted-foreground">{day(h.at)}</span>
                        {h.href ? (
                          h.href.startsWith("/") ? (
                            <Link href={h.href} className={cn("underline underline-offset-4", FOCUS)}>
                              {h.text}
                            </Link>
                          ) : (
                            <a href={h.href} target="_blank" rel="noopener noreferrer" className={cn("underline underline-offset-4", FOCUS)}>
                              {h.text}
                            </a>
                          )
                        ) : (
                          <span>{h.text}</span>
                        )}
                      </li>
                    ))}
                  </ol>
                )}
              </section>
            </div>
          </>
        )}
        {!item && !error && (
          <p className="flex items-center gap-2 text-sm text-muted-foreground md:col-span-2">
            <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden="true" /> Loading...
          </p>
        )}
      </div>
    </PostModal>
  );
}
