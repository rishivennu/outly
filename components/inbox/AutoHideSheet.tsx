"use client";
import { useEffect, useState } from "react";
import { EyeOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Sheet } from "@/components/shared/Sheet";
import { useToast } from "@/components/shared/Toast";
import { Switch } from "@/components/settings/notifications/parts";
import { api, ApiError } from "@/lib/client/api";
import { fmtHandle } from "@/lib/handle";
import { cn } from "@/lib/utils";
import type { RuleView } from "@/lib/threads/auto-hide";
import { stripButton } from "./InboxList";

/** R1481: "Hide replies that contain any of these words", per connected Threads account. Off until switched on. */
export function AutoHideButton({ onChanged }: { onChanged?: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className={cn(stripButton, "h-11 min-h-11")} aria-haspopup="dialog">
        <EyeOff className="h-4 w-4" aria-hidden="true" />
        <span>Auto hide</span>
      </button>
      <AutoHideSheet open={open} onOpenChange={setOpen} onChanged={onChanged} />
    </>
  );
}

const say = (e: unknown) => (e instanceof ApiError ? e.message : "Something got in the way. Try again.");
const splitWords = (s: string) => s.split(/[,\n]/).map((w) => w.trim()).filter(Boolean);

export function AutoHideSheet({ open, onOpenChange, onChanged }: { open: boolean; onOpenChange: (o: boolean) => void; onChanged?: () => void }) {
  const [rules, setRules] = useState<RuleView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    setError(null);
    api<{ rules: RuleView[] }>("/api/inbox/auto-hide").then((r) => setRules(r.rules), (e) => setError(say(e)));
  }, [open]);
  const put = (r: RuleView) => setRules((list) => (list ?? []).map((x) => (x.accountId === r.accountId ? r : x)));
  return (
    <Sheet open={open} onOpenChange={onOpenChange} title="Auto hide on Threads" description="Hide replies that contain any of these words. Switching it off shows them again.">
      {error && (
        <p role="alert" className="mb-3 text-sm text-destructive">
          {error}
        </p>
      )}
      {!rules && !error && <p className="text-sm text-muted-foreground">Loading…</p>}
      {rules?.length === 0 && <p className="text-sm text-muted-foreground">Connect a Threads account on the Accounts page first.</p>}
      <div className="grid gap-4">
        {rules?.map((r) => <RuleCard key={r.accountId} rule={r} onSaved={(x) => (put(x), onChanged?.())} />)}
      </div>
    </Sheet>
  );
}

function RuleCard({ rule, onSaved }: { rule: RuleView; onSaved: (r: RuleView) => void }) {
  const toast = useToast();
  const [draft, setDraft] = useState(rule.words.join(", "));
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const id = `ah-${rule.accountId}`;
  const changed = splitWords(draft).join("\n") !== rule.words.join("\n");

  const send = async (what: string, run: () => Promise<{ rule: RuleView; shown?: number; failed?: number; hidden?: number }>, done: (r: { shown?: number; failed?: number; hidden?: number }) => string) => {
    setBusy(what);
    setError(null);
    try {
      const r = await run();
      onSaved(r.rule);
      setDraft(r.rule.words.join(", "));
      toast(done(r));
    } catch (e) {
      setError(say(e));
    } finally {
      setBusy(null);
    }
  };
  const save = (patch: { on?: boolean; words?: string[] }) =>
    send("save", () => api("/api/inbox/auto-hide", { method: "PATCH", json: { accountId: rule.accountId, ...patch } }), (r) =>
      r.failed ? `Saved. ${r.failed} ${r.failed === 1 ? "reply" : "replies"} couldn't be shown yet; Outlly tries again soon.` : r.shown ? `Saved. ${r.shown} hidden ${r.shown === 1 ? "reply is" : "replies are"} showing again.` : "Saved.",
    );
  const check = () =>
    send("check", () => api("/api/inbox/auto-hide", { method: "POST", json: { accountId: rule.accountId, action: "check" } }), (r) =>
      r.hidden ? `Hid ${r.hidden} ${r.hidden === 1 ? "reply" : "replies"}.` : "Checked your newest posts. Nothing to hide.",
    );
  const unhide = (replyId: string) => send(`u:${replyId}`, () => api("/api/inbox/auto-hide", { method: "POST", json: { accountId: rule.accountId, action: "unhide", replyId } }), () => "Showing it again.");

  return (
    <section aria-labelledby={`${id}-name`} className="rounded-2xl bg-secondary/40 p-4">
      <p id={`${id}-name`} className="text-[13px] font-semibold text-muted-foreground">
        {rule.username}
        {rule.practice && " (practice)"}
      </p>
      <div className="mt-2 flex min-h-11 items-center justify-between gap-3">
        <span id={`${id}-l`} className="text-[15px] font-medium">
          Hide replies that contain any of these words
        </span>
        <Switch on={rule.on} onChange={(v) => void save({ on: v, ...(changed ? { words: splitWords(draft) } : {}) })} label="Hide replies that contain any of these words" disabled={!!busy} />
      </div>
      <label htmlFor={`${id}-words`} className="mt-3 block text-[13px] font-medium">
        Words or phrases, separated by commas
      </label>
      <textarea
        id={`${id}-words`}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        rows={2}
        maxLength={2000}
        className="mt-1 w-full rounded-xl bg-card px-3 py-2 text-[16px] hairline focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring lg:text-[14px]"
      />
      <p className="mt-1 text-[12px] text-muted-foreground">Up to 30. A word matches on its own, not inside a longer word. Your own replies are never hidden.</p>
      {error && (
        <p role="alert" className="mt-2 text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        <Button type="button" className="h-11" onClick={() => void save({ words: splitWords(draft) })} disabled={!!busy || !changed}>
          {busy === "save" ? "Saving…" : "Save words"}
        </Button>
        <Button type="button" variant="outline" className="h-11" onClick={() => void check()} disabled={!!busy || !rule.on || !rule.words.length}>
          {busy === "check" ? "Checking…" : "Check now"}
        </Button>
      </div>
      <h3 className="mt-5 text-[13px] font-semibold">Hidden automatically</h3>
      {rule.hidden.length === 0 ? (
        <p className="mt-1 text-[13px] text-muted-foreground">Nothing yet.</p>
      ) : (
        <ul className="mt-1 grid gap-1" aria-label="Hidden automatically">
          {rule.hidden.map((h) => (
            <li key={h.id} className="flex items-center gap-2 rounded-xl bg-card px-3 py-1.5 hairline">
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] font-medium">{fmtHandle(h.author) || "Someone on Threads"}</span>
                <span className="block truncate text-[12.5px] text-muted-foreground">
                  {h.text} <span className="text-foreground">· matched &ldquo;{h.word}&rdquo;</span>
                </span>
              </span>
              <Button type="button" variant="ghost" className="h-11 shrink-0" onClick={() => void unhide(h.id)} disabled={!!busy} aria-label={`Unhide the reply from ${h.author || "someone"}`}>
                {busy === `u:${h.id}` ? "Unhiding…" : "Unhide"}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
