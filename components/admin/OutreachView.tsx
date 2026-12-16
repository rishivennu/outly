"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { ExternalLink, Inbox, Mail, MailOpen, Reply, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import { useToast } from "@/components/shared/Toast";
import { adminApi } from "@/lib/client/admin-api";
import { cn } from "@/lib/utils";
import { FILTERS, KIND_WORD, STATUS_WORD, inFilter, needsEyes, replyHref, type FilterId, type MessageKind, type OutreachStatus } from "@/lib/outreach/shape";
import { Card, Empty, Pill } from "./ui";

type Row = { id: string; email: string; name: string | null; brand: string | null; kind: string; country: string | null; status: string; subject: string | null; snippet: string | null; unread: boolean; lastAt: string; messages: number };
type Msg = { id: string; direction: string; kind: string; subject: string | null; body: string; at: string };
type Thread = Omit<Row, "messages"> & { niche: string | null; sourceUrl: string | null; evidence: string | null; reason: string | null; draft: string | null; sentAt: string | null; followupDueAt: string | null; repliedAt: string | null; messages: Msg[] };

/** Fixed India time on server and client alike, so the first paint hydrates cleanly. */
const when = (d: string | null | undefined) => (d ? new Date(d).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" }) : "");
const who = (r: { name: string | null; brand: string | null; email: string }) => r.brand || r.name || r.email;
/** Only a web link is ever drawn as one: a javascript: or data: URL, or one that does not parse, is not a link. */
function webLink(u: string | null): URL | null {
  if (!u) return null;
  try {
    const url = new URL(u);
    return url.protocol === "https:" || url.protocol === "http:" ? url : null;
  } catch {
    return null;
  }
}

function StatusPill({ status }: { status: string }) {
  const s = STATUS_WORD[status as OutreachStatus];
  return <Pill tone={s?.tone ?? "muted"}>{s?.label ?? status}</Pill>;
}

export function OutreachView({ rows: initial }: { rows: Row[] }) {
  const toast = useToast();
  const [rows, setRows] = useState(initial);
  const [filter, setFilter] = useState<FilterId>(initial.some((r) => r.unread) ? "new" : "all");
  const [q, setQ] = useState("");
  const [sel, setSel] = useState<string | null>(null);
  const [thread, setThread] = useState<Thread | null>(null);
  const [loading, setLoading] = useState(false);
  const asked = useRef<string | null>(null);
  const pane = useRef<HTMLDivElement>(null);
  // A thread opened under a filter stays in that list until the filter changes, even once it is read.
  const [kept, setKept] = useState<string[]>([]);

  const counts = useMemo(() => Object.fromEntries(FILTERS.map((f) => [f.id, rows.filter((r) => inFilter(f.id, r)).length])) as Record<FilterId, number>, [rows]);
  const shown = useMemo(() => {
    const n = q.trim().toLowerCase();
    return rows.filter((r) => (inFilter(filter, r) || kept.includes(r.id)) && (!n || [r.email, r.name, r.brand, r.country, r.subject].some((v) => v?.toLowerCase().includes(n))));
  }, [rows, filter, q, kept]);

  async function mark(id: string, unread: boolean, quiet = false) {
    setRows((rs) => rs.map((r) => (r.id === id ? { ...r, unread } : r)));
    try {
      await adminApi("/api/admin/outreach", { method: "POST", json: { action: unread ? "unread" : "read", id } });
      if (!quiet) toast(unread ? "Marked unread" : "Marked read");
    } catch (e) {
      setRows((rs) => rs.map((r) => (r.id === id ? { ...r, unread: !unread } : r)));
      toast((e as Error).message, "error");
    }
  }

  /** Tapping a thread marks it read; the one that opens by itself on a wide screen stays new until you pick it. */
  async function open(id: string, markRead = true) {
    setSel(id);
    setKept((k) => (k.includes(id) ? k : [...k, id]));
    asked.current = id;
    // On a phone the thread sits under the list: bring it up, or the tap looks like it did nothing.
    if (markRead && !window.matchMedia("(min-width: 1024px)").matches) {
      const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      requestAnimationFrame(() => pane.current?.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" }));
    }
    setLoading(true);
    try {
      const r = await adminApi<{ lead: Thread }>(`/api/admin/outreach?id=${encodeURIComponent(id)}`);
      if (asked.current !== id) return;
      setThread(r.lead);
      if (markRead && rows.find((x) => x.id === id)?.unread) void mark(id, false, true);
    } catch (e) {
      if (asked.current === id) { setThread(null); toast((e as Error).message, "error"); }
    } finally {
      if (asked.current === id) setLoading(false);
    }
  }

  // The first thread in view opens by itself on wide screens, so the page never starts with an empty half.
  useEffect(() => {
    if (sel || !shown.length || !window.matchMedia("(min-width: 1024px)").matches) return;
    void open(shown[0].id, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!rows.length) return <Card><Empty icon={<Inbox />} title="No outreach yet" body="Every email the outreach job sends, and every reply, will appear here after its next run." /></Card>;

  const cur = sel ? rows.find((r) => r.id === sel) : undefined;
  const src = thread && thread.id === sel ? webLink(thread.sourceUrl) : null;
  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-[380px_minmax(0,1fr)]">
      <Card className="flex max-h-[78dvh] flex-col p-2 sm:p-2">
        <div className="flex flex-wrap gap-1.5 p-2" role="group" aria-label="Show">
          {FILTERS.map((f) => (
            <button key={f.id} type="button" onClick={() => { setFilter(f.id); setKept([]); }} aria-pressed={filter === f.id}
              className={cn("inline-flex h-9 items-center gap-1.5 rounded-full px-3 text-[12.5px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring touch:h-11",
                filter === f.id ? "bg-foreground text-background" : "bg-secondary text-muted-foreground hover:text-foreground")}>
              {f.label}<span className="sr-only">,</span><span className="tabular opacity-70">{counts[f.id]}</span>
            </button>
          ))}
        </div>
        <label className="relative mx-2 mb-2 block">
          <span className="sr-only">Search name, email or country</span>
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name, email or country"
            className="h-11 w-full rounded-full bg-secondary pl-9 pr-4 text-[13.5px] outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring" />
        </label>
        <ul className="min-h-0 flex-1 overflow-y-auto" aria-label="Outreach threads">
          {shown.map((r) => (
            <li key={r.id}>
              <button type="button" onClick={() => void open(r.id)} aria-current={sel === r.id ? "true" : undefined}
                className={cn("flex min-h-11 w-full gap-3 rounded-2xl p-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", sel === r.id ? "bg-secondary" : "hover:bg-foreground/[0.03]")}>
                <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full" style={{ background: r.unread ? "hsl(var(--lime))" : "transparent" }} aria-hidden />
                <span className="min-w-0 flex-1">
                  <span className={cn("block truncate text-[13.5px]", r.unread ? "font-semibold" : "font-medium")}>{who(r)}{r.unread && <span className="sr-only"> (new reply)</span>}</span>
                  <span className="block truncate text-[12px] text-muted-foreground">{r.email}{r.country ? ` · ${r.country}` : ""}</span>
                  {r.snippet && <span className="mt-1 line-clamp-2 text-[12.5px] text-foreground/80">{r.snippet}</span>}
                  <span className="mt-1.5 flex flex-wrap gap-1.5"><StatusPill status={r.status} />{r.kind === "agency" && <Pill>Agency</Pill>}</span>
                </span>
                <span className="shrink-0 text-[11px] text-muted-foreground">{when(r.lastAt)}</span>
              </button>
            </li>
          ))}
          {!shown.length && <li className="px-4 py-10 text-center text-[13px] text-muted-foreground">Nothing here.</li>}
        </ul>
      </Card>

      <div ref={pane} className="min-w-0 scroll-mt-4">
      {cur ? (
        <Card className="flex min-h-[60dvh] flex-col" aria-busy={loading}>
          <header className="mb-4 flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <h2 className="text-[18px] font-semibold leading-tight [overflow-wrap:anywhere]">{who(cur)}</h2>
              <p className="mt-0.5 text-[13px] text-muted-foreground [overflow-wrap:anywhere]">{cur.email}{cur.country ? ` · ${cur.country}` : ""}{thread?.niche ? ` · ${thread.niche}` : ""}</p>
              <div className="mt-2 flex flex-wrap gap-1.5"><StatusPill status={cur.status} /><Pill>{cur.kind === "agency" ? "Agency" : "Creator"}</Pill></div>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button asChild size="sm" variant="lime"><a href={replyHref(cur.email, thread?.subject ?? cur.subject)}><Reply className="h-4 w-4" aria-hidden />Reply</a></Button>
              <CopyButton size="sm" variant="subtle" text={cur.email} label="Copy email" what="Email" />
              <Button size="sm" variant="ghost" type="button" onClick={() => void mark(cur.id, !cur.unread)}>
                {cur.unread ? <MailOpen className="h-4 w-4" aria-hidden /> : <Mail className="h-4 w-4" aria-hidden />}{cur.unread ? "Mark read" : "Mark unread"}
              </Button>
            </div>
          </header>

          {thread && thread.id === cur.id && (
            <>
              {(src || thread.evidence) && (
                <div className="mb-4 rounded-2xl bg-secondary/50 p-3 text-[12.5px] leading-relaxed">
                  {src && (
                    <a href={src.href} target="_blank" rel="noopener noreferrer nofollow" className="inline-flex items-center gap-1 font-medium underline-offset-2 hover:underline [overflow-wrap:anywhere]">
                      Found on {src.hostname}<ExternalLink className="h-3.5 w-3.5" aria-hidden />
                    </a>
                  )}
                  {thread.evidence && <p className="mt-1 text-muted-foreground">&ldquo;{thread.evidence}&rdquo;</p>}
                  {thread.reason && (thread.status === "bounced" || thread.status === "failed") && <p className="mt-1 text-destructive">{thread.reason}</p>}
                  {thread.followupDueAt && thread.status === "sent" && <p className="mt-1 text-muted-foreground">Follow-up due {when(thread.followupDueAt)}</p>}
                </div>
              )}
              <ol className="flex flex-col gap-3" aria-label="Messages">
                {thread.messages.map((m) => (
                  <li key={m.id} className={cn("rounded-2xl p-4", m.direction === "out" ? "bg-secondary/60 sm:ml-10" : "border border-border/70 sm:mr-10", needsEyes(m.direction, m.kind) && "ring-1 ring-inset ring-[hsl(var(--lime)/0.5)]")}>
                    <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-[12px] text-muted-foreground">
                      <span className="font-semibold text-foreground">{m.direction === "out" ? "You" : who(cur)} · {KIND_WORD[m.kind as MessageKind] ?? m.kind}</span>
                      <span>{when(m.at)}</span>
                    </div>
                    {m.subject && <p className="mb-1.5 text-[13px] font-medium [overflow-wrap:anywhere]">{m.subject}</p>}
                    <p className="whitespace-pre-wrap text-[13.5px] leading-relaxed [overflow-wrap:anywhere]">{m.body}</p>
                  </li>
                ))}
                {!thread.messages.length && thread.draft && (
                  <li className="rounded-2xl border border-dashed border-border/80 p-4 sm:ml-10">
                    <div className="mb-2 text-[12px] font-semibold text-muted-foreground">Not sent yet · goes out in the lead&apos;s working hours</div>
                    {thread.subject && <p className="mb-1.5 text-[13px] font-medium">{thread.subject}</p>}
                    <p className="whitespace-pre-wrap text-[13.5px] leading-relaxed text-foreground/85 [overflow-wrap:anywhere]">{thread.draft}</p>
                  </li>
                )}
                {!thread.messages.length && !thread.draft && <li className="text-[13px] text-muted-foreground">No messages yet.</li>}
              </ol>
            </>
          )}
          {loading && (!thread || thread.id !== cur.id) && <p className="text-[13px] text-muted-foreground" role="status">Loading the thread...</p>}
        </Card>
      ) : (
        <Card className="hidden min-h-[60dvh] place-items-center lg:grid"><Empty icon={<Mail />} title="Pick a thread" /></Card>
      )}
      </div>
    </div>
  );
}
