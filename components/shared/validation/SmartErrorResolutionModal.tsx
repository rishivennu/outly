"use client";
import { useEffect, useId, useState } from "react";
import { ArrowLeft, CheckCircle2, ChevronDown } from "lucide-react";
import { Sheet } from "@/components/shared/Sheet";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { ResolverProgress } from "@/lib/client/validation-core";
import { ValidationStatusIndicator } from "./SmartActionButton";

/**
 * R1571: the one fix popup. It opens on everything that stands in the way, grouped ("Resolve 3 issues"), each with
 * the fields and actions that fix it right there. It never closes by itself after one fix: the count goes down as
 * each check passes, a fixed section folds to one line, and Save fixes lights once every required fix checks out.
 * Desktop: a centred panel with the actions pinned to its foot. Phones: a full-screen sheet, the actions pinned above
 * the keyboard and the home indicator. Closing with unsaved fixes asks first; nothing is ever sent from here.
 */
export interface SmartErrorResolutionModalProps {
  open: boolean;
  /** Closing for good. Called only after the person confirmed when there are unsaved fixes. */
  onClose: () => void;
  progress: ResolverProgress;
  /** Unsaved fixes in the popup, so a close asks first. */
  dirty: boolean;
  /** Commits every fix. The popup stays open if it throws. */
  onSave: () => void | Promise<void>;
  saving?: boolean;
  /** Words under the title: what and where ("2 posts, 3 accounts on Instagram and X"). */
  scope?: string | null;
  /** The line over Save: what saving does ("Saving approves the captions you fixed here"). */
  saveNote?: string | null;
  saveLabel?: string;
  children: React.ReactNode;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function resolverTitle(p: ResolverProgress) {
  if (!p.total) return "Nothing to fix";
  const left = p.remaining + p.elsewhere;
  if (left === 0) return p.approvals ? `Approve ${plural(p.approvals, "caption")}` : "Everything checks out";
  return `Resolve ${plural(left, "issue")}`;
}

/** The live line under the title: what is done, and every open item counted, fixes and approvals apart. */
export function resolverLine(p: ResolverProgress) {
  if (!p.total) return "";
  const left = p.remaining + p.elsewhere;
  const open = [left ? `${left} to fix` : "", p.approvals ? `${p.approvals} to approve` : ""].filter(Boolean).join(", ");
  return `${p.resolved} of ${p.total} done.${open ? ` ${open.replace(/^./, (c) => c.toUpperCase())}.` : ""}`;
}

export function SmartErrorResolutionModal({ open, onClose, progress, dirty, onSave, saving, scope, saveNote, saveLabel = "Save fixes", children }: SmartErrorResolutionModalProps) {
  const [asking, setAsking] = useState(false);
  const liveId = useId();
  const close = () => (dirty && !saving ? setAsking(true) : onClose());
  return (
    <Sheet
      open={open}
      onOpenChange={(o) => !o && close()}
      title={resolverTitle(progress)}
      description={scope ?? undefined}
      side="center"
      // Phones: the whole screen, under the status bar; desktop: the centred panel, a little wider for side-by-side fields.
      className="max-lg:top-0 max-lg:max-h-[100dvh] max-lg:rounded-none max-lg:pt-[var(--sa-t,0px)] lg:w-[640px]"
    >
      <p id={liveId} role="status" aria-live="polite" className="-mt-1 mb-3 text-[13px] text-muted-foreground">
        {resolverLine(progress)}
      </p>
      <div className="grid grid-cols-1 gap-3" data-testid="resolver-sections">
        {children}
      </div>
      {/* The footer stays in reach while the list scrolls (and above the keyboard on phones). */}
      <div className="sticky bottom-0 -mx-6 mt-5 border-t border-border/70 bg-background/85 px-6 pb-3 pt-3 backdrop-blur-md">
        {asking ? (
          <div role="alertdialog" aria-label="Discard your fixes?" className="flex flex-wrap items-center gap-2">
            <p className="min-w-0 flex-1 text-sm font-medium">Close without saving? The fixes waiting for Save are lost. Anything already applied here stays.</p>
            <Button variant="subtle" className="min-h-11" onClick={() => setAsking(false)} autoFocus>
              Keep fixing
            </Button>
            <Button variant="danger" className="min-h-11" onClick={() => (setAsking(false), onClose())}>
              Discard fixes
            </Button>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <p className="min-w-0 flex-1 text-xs text-muted-foreground">{progress.canSave ? (saveNote ?? "Every fix checks out.") : progress.remaining ? `Fix ${plural(progress.remaining, "issue")} above to save.` : progress.elsewhere ? `${plural(progress.elsewhere, "issue")} ${progress.elsewhere === 1 ? "needs" : "need"} its own step.` : "Checking your fixes."}</p>
            <Button variant="ghost" className="min-h-11" onClick={close} disabled={saving}>
              Cancel
            </Button>
            <Button variant={progress.canSave ? "lime" : "subtle"} className="min-h-11 min-w-32" onClick={() => void onSave()} disabled={!progress.canSave || !!saving || !dirty && progress.elsewhere > 0} aria-busy={saving || undefined} aria-describedby={liveId}>
              {saving ? "Saving" : saveLabel}
            </Button>
          </div>
        )}
      </div>
    </Sheet>
  );
}

/** One group in the popup: a title, its live state, and its fix. Folds to one line once fixed (it can be reopened). */
export function ResolutionSection({ title, status, icon, children, id, highlight }: { title: string; status: "unresolved" | "editing" | "validating" | "resolved" | "failed"; icon?: React.ReactNode; children: React.ReactNode; id?: string; highlight?: boolean }) {
  const [peek, setPeek] = useState(false);
  // A section being typed in never folds under the person's hands: fixed while focused, it stays open until folded.
  const [inside, setInside] = useState(false);
  const fixed = status === "resolved";
  const bodyId = useId();
  useEffect(() => {
    if (fixed && inside) setPeek(true);
  }, [fixed, inside]);
  return (
    <section
      id={id}
      data-fix-section={status}
      onFocus={() => setInside(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setInside(false);
      }}
      className={cn("rounded-[22px] p-3.5 transition-colors duration-200 hairline motion-reduce:transition-none", fixed ? "bg-success/[0.06]" : "bg-secondary/30", highlight && !fixed && "ring-2 ring-[hsl(var(--lime)/0.6)]")}
    >
      <div className="flex min-h-11 items-center gap-2.5">
        {fixed ? <CheckCircle2 className="h-5 w-5 shrink-0 text-success-ink" aria-hidden="true" /> : icon}
        <h3 className="min-w-0 flex-1 text-sm font-semibold leading-snug [overflow-wrap:anywhere]">{title}</h3>
        <ValidationStatusIndicator status={status} />
        {fixed && (
          <button type="button" className="-mr-1.5 grid h-11 w-11 shrink-0 place-items-center rounded-full text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring [@media(hover:hover)]:hover:bg-secondary" aria-expanded={peek} aria-controls={bodyId} onClick={() => setPeek((v) => !v)} aria-label={peek ? `Fold ${title}` : `Show ${title}`}>
            <ChevronDown className={cn("h-4 w-4 transition-transform duration-200 motion-reduce:transition-none", peek && "rotate-180")} aria-hidden="true" />
          </button>
        )}
      </div>
      <div id={bodyId} hidden={fixed && !peek && !inside} className="mt-2">
        {children}
      </div>
    </section>
  );
}

/** After the popup sent you to a step to fix something, one tap back to where you approve. */
export function ReturnToApprovalAction({ onReturn, label = "Return to approval", note, className }: { onReturn: () => void; label?: string; note?: string | null; className?: string }) {
  return (
    <div role="region" aria-label="Back to approval" className={cn("flex flex-wrap items-center gap-2 rounded-[20px] bg-[hsl(var(--lime)/0.10)] p-2 pl-4 ring-1 ring-inset ring-[hsl(var(--lime)/0.35)]", className)}>
      <p className="min-w-0 flex-1 text-[13px] font-medium">{note ?? "Fix it here, then go back. Everything else is as you left it."}</p>
      <Button variant="primary" size="sm" className="min-h-11" onClick={onReturn}>
        <ArrowLeft className="h-4 w-4" aria-hidden="true" /> {label}
      </Button>
    </div>
  );
}
