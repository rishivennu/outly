"use client";
import { useState } from "react";
import { ArrowLeft, ArrowRight, CalendarClock, Eye, Loader2, Save, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Sheet } from "@/components/shared/Sheet";
import { PlatformOrb } from "@/components/shared/PlatformIcon";
import { PLATFORM_META, type Platform } from "@/lib/domain";
import { cn } from "@/lib/utils";
import { DOCK_BAR_LIFT } from "@/lib/nav-config";
import { PreviewFor } from "./Previews";
import { publishLabel } from "./publish";
import type { AccountView, Draft, Step } from "./types";
import { SmartActionButton } from "@/components/shared/validation/SmartActionButton";
import type { ActionLabels, ActionView } from "@/lib/client/validation-core";

export interface BarInput {
  online: boolean;
  hasMedia: boolean;
  uploadFailed: boolean;
  /** R1209: the main caption on Your Story is written. Everywhere is written from it, so it is the gate. */
  hasCaption: boolean;
  /** Every place switched on is connected, passes its checks and has been approved. */
  ready: boolean;
  enabledCount: number;
  launching: boolean;
  saving: boolean;
  /** Phase 3: the bar changes with the step. Left out, it is the Steps 1 and 2 bar. */
  step?: Step;
  mode?: "now" | "schedule";
  /** The places that will really get it (connected, checked, approved). Names the Publish button. */
  targets?: Platform[];
  /** Names of the places still to approve on Everywhere, for the reason under the bar. */
  pending?: string[];
  /** Why the time picked can't be booked (past, a clash, a platform rule), or null. */
  scheduleIssue?: string | null;
  /** Phase 4: a draft is saved (on the server or in this browser), so Step 1 offers Save draft. */
  hasDraft?: boolean;
  /** Phase 4: work still running in the background (captions), shown in the note when nothing blocks. */
  activity?: string | null;
  /** Captions are being burned in: the video is about to change, so nothing is sent until it has. */
  burning?: boolean;
  /** 1170: where the Step 1 upload stands. Continue waits until the server has the video. */
  upload?: "idle" | "uploading" | "paused" | "failed" | "done";
  /** 0..1 while uploading, for the note. */
  progress?: number;
  /** The creator has already been on Your Story this session, so going forward again doesn't wait for the upload. */
  storySeen?: boolean;
  /** Continue was pressed and Your Story is opening. */
  moving?: boolean;
}
export interface BarAction {
  disabled: boolean;
  /** Why it is off, in plain words. */
  hint: string | null;
}
export type BarId = "save" | "preview" | "schedule" | "publish" | "continue" | "back";
export interface BarButton extends BarAction {
  id: BarId;
  label: string;
  /** Exactly one button is lit on every step. */
  primary: boolean;
  /** Working: the button shows a spinner. */
  loading?: boolean;
  /** What the button does, for the tooltip and screen readers. */
  about?: string;
}
export interface BarState {
  save: BarAction;
  preview: BarAction;
  schedule: BarAction;
  publish: BarAction;
  /** The one line shown above the buttons. */
  note: string | null;
  /** What the bar shows, left to right, for this step. */
  buttons: BarButton[];
}

export const OFFLINE_SEND = "You're offline. Publishing and scheduling come back when you reconnect.";
export const BURN_SEND = "Captions are still being burned in.";
export const SAVE_ABOUT = "Save draft keeps it in Content. Nothing is posted.";

const list = (xs: string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}` : (xs[0] ?? ""));

/** Pure, so the rules are tested apart from the screen. */
export function barState(i: BarInput): BarState {
  const step = i.step ?? "video";
  const mode = i.mode ?? "now";
  const base = !i.hasMedia
    ? "Add a video first."
    : i.uploadFailed
      ? "Your video didn't upload. Try it again first."
      : i.upload === "paused"
        ? "Your upload is paused. Resume it on Your Video first."
      : i.enabledCount === 0
        ? "Pick at least one place to send it."
        : !i.hasCaption
          ? "Write your caption on Your Story first."
          : null;
  // R1206: on Launch the note names who is held; the list above has the one action that clears each.
  const heldLine = i.pending?.length ? (i.pending.length === 1 ? `${i.pending[0]} isn't ready yet. Fix it or leave it out in the list above.` : `${list(i.pending)} aren't ready yet. Fix them or leave them out in the list above.`) : "Some places aren't ready yet. Leave them out or fix them in Everywhere.";
  const notReady = step === "launch" ? heldLine : i.pending?.length ? `Approve ${list(i.pending)} first.` : "Approve each platform caption on the Everywhere step first.";
  const sendBlock = !i.online ? OFFLINE_SEND : (base ?? (!i.ready ? notReady : i.burning ? BURN_SEND : null));
  const send: BarAction = { disabled: !!sendBlock || i.launching, hint: sendBlock };
  // 1170: a paused upload has no video on the server yet, so there is nothing to save until it resumes.
  const save: BarAction = { disabled: !i.hasMedia || i.saving || i.upload === "paused", hint: i.upload === "paused" ? "Resume your upload first." : null };
  const saveBtn = { id: "save" as const, label: "Save draft", primary: false, about: SAVE_ABOUT, ...save };
  const preview: BarAction = { disabled: !i.hasMedia, hint: null };
  const flat = { save, preview, schedule: send, publish: send };
  const activity = i.activity || null;

  // Phase 4: Steps 1 and 2 use the same one-lit-button bar as Everywhere and Launch. Nothing is sent from here.
  if (step === "video") {
    const up = i.upload ?? (i.uploadFailed ? "failed" : "done");
    const pct = i.progress != null ? ` (${Math.round(Math.max(0, Math.min(1, i.progress)) * 100)}%)` : "";
    const goBlock = !i.hasMedia
      ? "Add a video to continue to your story."
      : up === "failed"
        ? "Your video didn't upload. Try it again, or pick another, to continue."
        : up === "paused"
          ? "Your upload is paused. Resume it to continue."
          : up === "uploading" && !i.storySeen
            ? `Your video is uploading${pct}. Continue opens as soon as it's in.`
            : null;
    // 1212: once the server has the file, the bar says so and points at the next step (only on a confirmed "done").
    const ready = !goBlock && i.upload === "done" && !activity ? "Your video is in. Nothing is posted yet." : null;
    return {
      ...flat,
      note: goBlock ?? activity ?? ready,
      buttons: [
        // R1364: Save draft sits beside Continue as soon as there is a video to save (the save waits for the upload).
        ...(i.hasDraft || i.hasMedia ? [saveBtn] : []),
        { id: "continue", label: i.moving ? "Opening your story" : "Continue to Your Story", primary: true, disabled: !!goBlock || !!i.moving, hint: goBlock, loading: !!i.moving },
      ],
    };
  }
  if (step === "story") {
    const goBlock = !i.hasMedia ? "Add a video first." : !i.hasCaption ? "Write your caption to continue to Everywhere." : null;
    const failed = i.hasMedia && i.uploadFailed ? "Your video didn't upload. Try it again first." : null;
    return {
      ...flat,
      note: goBlock ?? failed ?? activity ?? (!i.online ? OFFLINE_SEND : null),
      buttons: [
        saveBtn,
        { id: "preview", label: "Preview", primary: false, ...preview },
        { id: "continue", label: "Continue to Everywhere", primary: true, disabled: !!goBlock, hint: goBlock },
      ],
    };
  }

  if (step === "everywhere") {
    // Moving on works offline: nothing is sent from here.
    const goBlock = base ?? (!i.ready ? notReady : null);
    return {
      ...flat,
      note: goBlock ?? activity ?? (!i.online ? OFFLINE_SEND : null),
      buttons: [
        saveBtn,
        { id: "preview", label: "Preview", primary: false, ...preview },
        { id: "continue", label: "Continue to Launch", primary: true, disabled: !!goBlock, hint: goBlock },
      ],
    };
  }
  if (step === "launch") {
    const block = sendBlock ?? (mode === "schedule" ? (i.scheduleIssue ?? null) : null);
    const go: BarAction = { disabled: !!block || i.launching, hint: block };
    const label = i.launching ? (mode === "schedule" ? "Scheduling" : "Publishing") : publishLabel(i.targets ?? [], mode, PLATFORM_META);
    return {
      ...flat,
      publish: go,
      note: block ?? activity,
      buttons: [
        { id: "back", label: "Back to editing", primary: false, disabled: i.launching, hint: null },
        // R1480: Publish now or Schedule is picked once, in the Launch panel; the bar keeps Save draft instead.
        { ...saveBtn, disabled: save.disabled || i.launching },
        { id: "publish", label, primary: true, ...go },
      ],
    };
  }
  return { ...flat, note: sendBlock, buttons: [] };
}

const GRID: Record<number, string> = {
  1: "grid-cols-1",
  2: "grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)]",
  3: "grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.6fr)]",
};

interface Props {
  state: BarState;
  saveLabel: string;
  onAction: (id: BarId) => void;
  className?: string;
  /** 1170: Step 1's bar keeps one row of icon and label on phones too. R1484: every step's bar spans its column. */
  fill?: boolean;
  /** 1182: the folded Pip button on phones and tablets. It floats over the bar's right end, with room kept above. */
  pip?: React.ReactNode;
  /** R1523: Step 1 before a video is in: the bar stays in the page flow at every width, so it never covers the drop zone
   *  (Continue cannot be used yet anyway). Pip still floats, from its own sticky holder. */
  flow?: boolean;
  /**
   * R1571: buttons whose look comes from the workflow's checks (SmartActionButton) instead of on or off: "Fix 2
   * issues" and "Review & approve" stay pressable and open the fixes, ready is lime, a send in flight spins.
   */
  smart?: Partial<Record<BarId, SmartBar>>;
}

export interface SmartBar {
  view: ActionView;
  labels: ActionLabels;
  onResolve: () => void;
  onLocked?: () => void;
}

const ICON: Record<BarId, typeof Save> = { save: Save, preview: Eye, schedule: CalendarClock, publish: Send, continue: ArrowRight, back: ArrowLeft };

/**
 * The one set of post actions on every step, in one compact bar. Sticky in the page flow (not fixed), so the
 * end of the page always scrolls clear of it. 11-16: on phones it sits 12px above the shell's tab bar (62px plus the
 * safe area; 11-19: the bar floats and only compacts on a long scroll, so this one holds its place), so the
 * two never stack and never leave a gap. The assistant drawer opens over both. R1484: from 640px it spans the content
 * column on every step, the note on the left and the buttons on the right, all one height.
 */
export function ActionBar({ state, saveLabel, onAction, className, fill, pip, flow, smart }: Props) {
  // R1571: the lead smart button's reason fills the note when the gate has nothing to say (a failed send, a lock).
  const lead = state.buttons.map((b) => smart?.[b.id]).find(Boolean);
  const note = lead?.view.state === "failed" || lead?.view.state === "locked" ? lead.view.reason : (state.note ?? (lead && lead.view.state !== "ready" ? lead.view.reason : null));
  // R1364: Step 1's bar (fill) keeps one row on phones too, icon and label side by side, every button the same height.
  const btn = fill ? "h-auto min-h-12 min-w-0 gap-2 px-3 text-sm font-semibold sm:min-h-11 sm:px-5" : "h-auto min-h-[52px] min-w-0 flex-col gap-0.5 px-1 text-xs font-semibold sm:min-h-11 sm:flex-row sm:gap-2 sm:px-5 sm:text-sm";
  // 1182: in the app Create has no tab bar, so the bar sits 12px off the bottom; focus scrolls fields clear of it.
  const stick = cn("sticky bottom-[var(--sa-float)] [html[data-app]_&]:bottom-[calc(var(--sa-b)+12px)] lg:bottom-4", DOCK_BAR_LIFT);
  return (
    <>
      {/* R1523: with the bar in the flow, Pip keeps floating on its own: a zero-height sticky holder, the button above it. */}
      {pip && flow && (
        <div className={cn("z-30 mt-[70px] h-0 xl:hidden", stick)}>
          <div className="absolute bottom-0 right-1">{pip}</div>
        </div>
      )}
    <div role="region" aria-label="Post actions" className={cn("z-30 mt-6", flow ? "relative" : [stick, "max-lg:[html:has(&)]:scroll-pb-[calc(var(--sa-b)+210px)]"], pip && (flow ? "mt-2.5 xl:mt-6" : "max-xl:mt-[70px]"), className)}>
      {pip && !flow && <div className="absolute bottom-full right-1 mb-2.5 xl:hidden">{pip}</div>}
      {/* Step 1's two buttons fit beside the note from 640px; three need 768px before the note moves beside them. */}
      <div className={cn("glass-strong w-full rounded-[22px] p-1.5 shadow-[0_18px_40px_-24px_hsl(var(--foreground)/0.45)] hairline", fill ? "sm:flex sm:items-center sm:gap-3 sm:rounded-[26px] sm:pl-5" : "md:flex md:items-center md:gap-3 md:rounded-[26px] md:pl-5")}>
        {note && (
          <p id="bar-note" className={cn("px-2.5 pb-1.5 pt-1 text-xs leading-snug text-muted-foreground", fill ? "sm:min-w-0 sm:flex-1 sm:p-0 sm:text-[13px]" : "md:min-w-0 md:flex-1 md:p-0 md:text-[13px]")} aria-live="polite">
            {note}
          </p>
        )}
        <div className={cn("grid gap-1.5", fill && state.buttons.length === 2 ? "grid-cols-[auto_minmax(0,1fr)]" : (GRID[state.buttons.length] ?? GRID[3]), fill ? "sm:ml-auto sm:flex sm:shrink-0 sm:gap-2" : "md:ml-auto md:flex md:shrink-0 md:gap-2")}>
          {state.buttons.map((b) => {
            const on = b.primary;
            const Icon = b.loading ? Loader2 : b.id === "save" && saveLabel === "Saving" ? Loader2 : ICON[b.id];
            const text = b.id === "save" ? saveLabel : b.label;
            const sm = smart?.[b.id];
            if (sm)
              return (
                <SmartActionButton
                  key={b.id}
                  view={sm.view}
                  labels={sm.labels}
                  onRun={() => onAction(b.id)}
                  onResolve={sm.onResolve}
                  onLocked={sm.onLocked}
                  icon={ICON[b.id]}
                  iconAfter={b.id === "continue"}
                  describedBy={note ? "bar-note" : undefined}
                  className={cn(btn, "sm:min-w-44")}
                  labelClassName="max-w-full whitespace-normal text-balance leading-tight sm:truncate sm:whitespace-nowrap"
                />
              );
            return (
              <Button key={b.id} variant={on ? "lime" : "subtle"} className={cn(btn, on && "sm:min-w-44", !on && "shadow-[0_1px_2px_hsl(var(--foreground)/0.06)]")} onClick={() => onAction(b.id)} disabled={b.disabled} aria-busy={b.loading || undefined} aria-haspopup={b.id === "preview" ? "dialog" : undefined} title={b.about} aria-describedby={b.hint && on ? "bar-note" : b.about ? `bar-${b.id}-about` : undefined}>
                {/* The forward arrow reads after its words; every other icon leads. */}
                {!(b.id === "continue" && Icon === ArrowRight) && <Icon className={cn("h-4 w-4 shrink-0", Icon === Loader2 && "animate-spin motion-reduce:animate-none", fill && !on && Icon !== Loader2 && "max-[379px]:hidden")} aria-hidden="true" />}
                <span className="max-w-full whitespace-normal text-balance leading-tight sm:truncate sm:whitespace-nowrap">{text}</span>
                {b.id === "continue" && Icon === ArrowRight && <ArrowRight className="h-4 w-4" aria-hidden="true" />}
              </Button>
            );
          })}
        </div>
        {state.buttons.map((b) => b.about && <span key={b.id} id={`bar-${b.id}-about`} className="sr-only">{b.about}</span>)}
      </div>
    </div>
    </>
  );
}

/**
 * How the post looks in each place it is going. One preview player at a time; the caller pauses the
 * page's own player when this opens, so two videos never play over each other.
 */
export function PreviewSheet({ open, onOpenChange, platforms, drafts, accounts, src, poster }: { open: boolean; onOpenChange: (o: boolean) => void; platforms: Platform[]; drafts: Record<Platform, Draft>; accounts: Partial<Record<Platform, AccountView>>; src: string | null; poster: string | null }) {
  const [picked, setPicked] = useState<Platform | null>(null);
  const pl = picked && platforms.includes(picked) ? picked : platforms[0];
  const acct = pl ? accounts[pl] : undefined;
  const props = pl ? { draft: drafts[pl], src, poster, handle: acct?.username ?? `your${pl}`, name: acct?.displayName ?? acct?.username ?? "You", avatar: acct?.avatar } : null;
  return (
    <Sheet open={open} onOpenChange={onOpenChange} title="Preview" description={pl ? `How it looks on ${PLATFORM_META[pl].name}.` : "Switch on a place to send it to see a preview."} side="center">
      {platforms.length > 1 && (
        <div role="tablist" aria-label="Preview for" className="-mx-1 mb-4 flex gap-1.5 overflow-x-auto px-1 pb-1">
          {platforms.map((x) => (
            <button
              key={x}
              type="button"
              role="tab"
              aria-selected={x === pl}
              onClick={() => setPicked(x)}
              className={cn(
                "flex min-h-11 shrink-0 items-center gap-2 rounded-full px-3.5 text-sm font-semibold transition-[background-color,color] duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none hairline",
                x === pl ? "bg-foreground text-background" : "text-muted-foreground [@media(hover:hover)]:hover:bg-secondary [@media(hover:hover)]:hover:text-foreground",
              )}
            >
              <PlatformOrb platform={x} size={20} surface={x === pl ? "inverse" : undefined} />
              {PLATFORM_META[x].name}
            </button>
          ))}
        </div>
      )}
      {props && pl ? (
        <div key={pl} className="mx-auto w-full max-w-[300px]">
          <PreviewFor platform={pl} {...props} />
        </div>
      ) : (
        <p className="py-8 text-center text-sm text-muted-foreground">Nothing is switched on yet. Switch a platform on in Everywhere.</p>
      )}
    </Sheet>
  );
}
