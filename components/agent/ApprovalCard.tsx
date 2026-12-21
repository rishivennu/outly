"use client";
import { useState } from "react";
import { PlatformGlyph } from "@/components/shared/PlatformIcon";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/field";
import { useToast } from "@/components/shared/Toast";
import type { Platform } from "@/lib/domain";
import type { ApprovalView } from "@/lib/agent/views";
import { cn } from "@/lib/utils";
import { agentApi, errText, PracticeTag, StatusText, When } from "./bits";
import { applyEdits, approvalState, editableFields, KIND_LABEL, originalText, platformName, previewRows, RISK_LABEL, RISK_TONE } from "./agent-core";

type Mode = "view" | "edit" | "changes" | "reject";

/**
 * One pending action, shown exactly as it would go out. Owners and managers decide; everyone else reads it with the
 * reason they can't. The answer of a decision is the source of truth: the card only changes when the API says so.
 */
export function ApprovalCard({ a, canDecide, onDecided, now }: { a: ApprovalView; canDecide: boolean; onDecided: (r: unknown) => void; now: number }) {
  const toast = useToast();
  const [mode, setMode] = useState<Mode>("view");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const fields = editableFields(a.payload);
  const [edits, setEdits] = useState<string[]>(() => fields.map((f) => f.value));
  const state = approvalState(a, now);
  const rows = previewRows(a.payload);
  const original = originalText(a.context);

  const decide = async (action: "approve" | "reject" | "edit" | "request-changes", body: Record<string, unknown>) => {
    setBusy(true);
    try {
      const r = await agentApi(`/api/agent/approvals/${encodeURIComponent(a.id)}/${action}`, { method: "POST", json: { version: a.version, ...body } });
      toast(action === "approve" || action === "edit" ? "Approved. The run below shows what happens next." : action === "reject" ? "Rejected. The agent won't do this." : "Sent back with your note.", "ok");
      setMode("view");
      onDecided(r);
    } catch (e) {
      toast(errText(e), "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <article className="rounded-[20px] bg-secondary/40 p-3 hairline sm:p-4" aria-label={a.summary}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        {a.platform && <PlatformGlyph platform={a.platform as Platform} className="h-5 w-5 shrink-0" />}
        <span className="text-[13px] font-semibold">{KIND_LABEL[a.kind]}</span>
        {a.accountLabel && <span className="min-w-0 truncate text-[13px] text-muted-foreground">{a.platform ? `${platformName(a.platform)} · ` : ""}{a.accountLabel}</span>}
        <StatusText tone={RISK_TONE[a.risk]} label={RISK_LABEL[a.risk]} className="ml-auto text-[12px]" />
        {a.practice && <PracticeTag />}
      </div>
      <p className="mt-1.5 text-sm font-medium [overflow-wrap:anywhere]">{a.summary}</p>
      <p className="text-[12px] text-muted-foreground">Asked <When at={a.createdAt} /></p>
      {a.reason && <p className="mt-1 text-[13px] text-muted-foreground">{a.reason}</p>}

      {original && (
        <blockquote className="mt-3 rounded-2xl border-l-2 border-border/60 bg-background/60 px-3 py-2 text-[13px]">
          {original.author && <span className="block font-semibold">{original.author}</span>}
          <span className="text-muted-foreground [overflow-wrap:anywhere]">{original.text}</span>
        </blockquote>
      )}

      {mode === "edit" ? (
        <div className="mt-3 grid grid-cols-1 gap-3">
          {fields.map((f, i) => (
            <label key={f.path.join(".")} className="grid grid-cols-1 gap-1 text-[13px] font-medium">
              {f.label}
              <Textarea rows={3} value={edits[i]} onChange={(e) => setEdits((xs) => xs.map((x, j) => (j === i ? e.target.value : x)))} />
            </label>
          ))}
        </div>
      ) : (
        <dl className="mt-3 grid grid-cols-1 gap-1.5 text-[13px]">
          {rows.map((r, i) => (
            <div key={`${r.label}-${i}`} className="grid grid-cols-1 gap-0.5 sm:grid-cols-[9rem_minmax(0,1fr)] sm:gap-3">
              <dt className="text-muted-foreground">{r.label}</dt>
              <dd className="whitespace-pre-wrap [overflow-wrap:anywhere]">{r.kind === "datetime" ? <When at={r.value} long /> : r.value}</dd>
            </div>
          ))}
        </dl>
      )}

      {(mode === "changes" || mode === "reject") && (
        <label className="mt-3 grid grid-cols-1 gap-1 text-[13px] font-medium">
          {mode === "changes" ? "What should change?" : "Why not? (optional)"}
          <Textarea rows={2} value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
        </label>
      )}

      <div className="mt-3 text-[12px] text-muted-foreground">
        {state === "expired" ? <span className="font-semibold text-warning-ink">Expired. Nothing was sent; ask the agent again if you still want it.</span> : a.expiresAt ? <>Open until <When at={a.expiresAt} /></> : null}
        {state === "closed" && <span>{a.status === "approved" || a.status === "executed" ? "Approved" : a.status === "rejected" ? "Rejected" : a.status === "superseded" ? "Replaced by a newer version" : "Changes requested"}{a.decidedAt ? " " : ""}<When at={a.decidedAt} /></span>}
      </div>

      {state === "open" && (canDecide ? (
        <div className={cn("mt-3 flex flex-wrap gap-2")}>
          {mode === "view" && (
            <>
              <Button variant="lime" size="sm" disabled={busy} onClick={() => decide("approve", {})}>{busy ? "Working…" : "Approve"}</Button>
              {fields.length > 0 && <Button variant="subtle" size="sm" disabled={busy} onClick={() => setMode("edit")}>Edit and approve</Button>}
              <Button variant="ghost" size="sm" disabled={busy} onClick={() => setMode("changes")}>Request changes</Button>
              <Button variant="danger" size="sm" disabled={busy} onClick={() => setMode("reject")}>Reject</Button>
            </>
          )}
          {mode === "edit" && (
            <>
              <Button variant="lime" size="sm" disabled={busy || edits.some((x) => !x.trim())} onClick={() => decide("edit", { changes: applyEdits(a.payload, fields.map((f, i) => ({ path: f.path, value: edits[i]! }))) })}>{busy ? "Working…" : "Save and approve"}</Button>
              <Button variant="ghost" size="sm" disabled={busy} onClick={() => setMode("view")}>Cancel</Button>
            </>
          )}
          {mode === "changes" && (
            <>
              <Button variant="primary" size="sm" disabled={busy || !note.trim()} onClick={() => decide("request-changes", { note: note.trim() })}>{busy ? "Working…" : "Send back"}</Button>
              <Button variant="ghost" size="sm" disabled={busy} onClick={() => setMode("view")}>Cancel</Button>
            </>
          )}
          {mode === "reject" && (
            <>
              <Button variant="danger" size="sm" disabled={busy} onClick={() => decide("reject", note.trim() ? { note: note.trim() } : {})}>{busy ? "Working…" : "Reject"}</Button>
              <Button variant="ghost" size="sm" disabled={busy} onClick={() => setMode("view")}>Cancel</Button>
            </>
          )}
        </div>
      ) : (
        <p className="mt-3 text-[13px] text-muted-foreground">Only the owner or a manager can approve this.</p>
      ))}
    </article>
  );
}
