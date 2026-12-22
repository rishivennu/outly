"use client";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { usePathname } from "next/navigation";
import { Annoyed, Check, Frown, Laugh, Meh, Smile, X } from "lucide-react";
import { isApp } from "@/lib/app-mode";
import { FEEDBACK_COMMENT_MAX, FEEDBACK_RATINGS, FEEDBACK_TAGS, type FeedbackTag } from "@/lib/feedback-core";
import { PANEL } from "@/lib/motion/fluid";
import { usePanelPresence } from "@/lib/motion/useFluid";
import { cn } from "@/lib/utils";

const SESSION_KEY = "outlly:feedback:day1";
// Well after the page settles: the person came to do something, the question can wait.
const FIRST_WAIT = 18_000;
const RETRY_EVERY = 4000;
const GIVE_UP_AFTER = 180_000;
const THANKS_FOR = 2600;
const FACES = [Frown, Annoyed, Meh, Smile, Laugh] as const;
// Real dialogs, the cookie choice and the other corner cards (dock intro, install) always come first.
const OTHERS = '[role="dialog"],[role="alertdialog"],[aria-labelledby="cc-title"],[aria-label="Meet your new Outlly dock"],[aria-label="Meet Liquid Glass"],[aria-label="Install Outlly"]';
// Writing a post, cutting clips or editing a video (R1562) is focused work: the card never shows there.
const BUSY_PATHS = /^\/(create|clipper|editor|agent)(\/|$)/;

const otherUp = () => !!document.documentElement.dataset.onboarding || !!document.querySelector(OTHERS);

function seen(): boolean {
  try {
    return !!sessionStorage.getItem(SESSION_KEY);
  } catch {
    return false;
  }
}
function markSeen() {
  try {
    sessionStorage.setItem(SESSION_KEY, "1");
  } catch {
    // Private mode: the account still remembers the answer.
  }
}

type Step = "rate" | "more" | "sent";

/**
 * R1475: one private "How is Outlly so far?" card, a day after signing up. The layout mounts it only for the account
 * owner (never under View as or for a team member); the server has the last word before it shows. A region, not a
 * dialog: no focus trap, it never takes focus, and it steps aside while a real dialog is up.
 */
export function FeedbackPrompt() {
  const path = usePathname() ?? "";
  const [open, setOpen] = useState(false);
  const [covered, setCovered] = useState(false);
  const [step, setStep] = useState<Step>("rate");
  const [rating, setRating] = useState<number | null>(null);
  const [tags, setTags] = useState<FeedbackTag[]>([]);
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const decided = useRef(false);
  const card = useRef<HTMLDivElement>(null);
  const busyPath = BUSY_PATHS.test(path);
  const showing = open && !covered && !busyPath;
  const shown = usePanelPresence(showing, card, PANEL.rise, "100% 100%");

  useEffect(() => {
    if (decided.current || seen()) return;
    const start = Date.now();
    let live = true;
    let other = false;
    let timer: ReturnType<typeof setTimeout>;
    // The guided tour or a page's first-visit tips own this visit; ask on a later one.
    const onTour = () => (other = true);
    window.addEventListener("outly:tour", onTour);
    window.addEventListener("outly:guide", onTour);
    const attempt = async () => {
      if (!live || decided.current) return;
      if (other || seen()) return void (decided.current = true);
      if (document.hidden || otherUp() || BUSY_PATHS.test(location.pathname)) {
        // No session key: the next visit tries again.
        if (Date.now() - start + RETRY_EVERY <= GIVE_UP_AFTER) timer = setTimeout(attempt, RETRY_EVERY);
        else decided.current = true;
        return;
      }
      decided.current = true;
      try {
        const r = await fetch("/api/feedback", { cache: "no-store" });
        const d = (await r.json().catch(() => null)) as { ask?: boolean } | null;
        if (!live || !r.ok || !d?.ask) return;
      } catch {
        return;
      }
      markSeen();
      setOpen(true);
    };
    const begin = () => (timer = setTimeout(attempt, FIRST_WAIT));
    if (document.readyState === "complete") begin();
    else window.addEventListener("load", begin, { once: true });
    return () => {
      live = false;
      clearTimeout(timer);
      window.removeEventListener("load", begin);
      window.removeEventListener("outly:tour", onTour);
      window.removeEventListener("outly:guide", onTour);
    };
  }, []);

  // While open: a dialog, the onboarding or a cookie choice coming up hides the card (answers kept), and it comes back after.
  useEffect(() => {
    if (!open) return;
    const check = () => setCovered(otherUp());
    check();
    const t = setInterval(check, 1000);
    return () => clearInterval(t);
  }, [open]);

  useEffect(() => {
    if (step !== "sent") return;
    const t = setTimeout(() => setOpen(false), THANKS_FOR);
    return () => clearTimeout(t);
  }, [step]);

  const notNow = () => {
    setOpen(false);
    // Remembered on the account; keepalive so a navigation right after still lands it.
    void fetch("/api/feedback", { method: "DELETE", keepalive: true }).catch(() => {});
  };

  const pick = (n: number) => {
    setRating(n);
    setError(null);
    if (step === "rate") setStep("more");
  };

  const toggle = (id: FeedbackTag) => setTags((t) => (t.includes(id) ? t.filter((x) => x !== id) : [...t, id]));

  const send = async () => {
    if (rating === null || busy) return;
    setBusy(true);
    setError(null);
    try {
      const r = await fetch("/api/feedback", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ rating, tags, comment: comment.trim(), source: isApp() ? "app" : "web" }),
      });
      if (!r.ok) {
        const d = (await r.json().catch(() => null)) as { error?: string } | null;
        throw new Error(d?.error || "Could not send that.");
      }
      setStep("sent");
    } catch (e) {
      setError(e instanceof Error && e.message !== "Failed to fetch" ? e.message : "Could not send that. Check your connection.");
    } finally {
      setBusy(false);
    }
  };

  if (!shown) return null;
  const chip = "inline-flex h-9 items-center gap-1.5 rounded-full border px-3 text-[13px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring touch:h-11";
  return createPortal(
    <div
      ref={card}
      role="region"
      aria-labelledby="fb-title"
      data-pip-avoid
      onKeyDown={(e) => {
        if (e.key === "Escape" && step !== "sent") {
          e.stopPropagation();
          notNow();
        }
      }}
      className="glass-strong fixed inset-x-3 bottom-[var(--sa-float)] z-[60] max-h-[calc(100dvh-var(--sa-float)-72px)] overflow-y-auto rounded-[24px] p-4 shadow-2xl sm:left-auto sm:right-6 sm:w-[360px] lg:bottom-[max(24px,var(--sa-b))] lg:p-5 lg:[body:has([data-nav=dock])_&]:bottom-[calc(max(16px,var(--sa-b))+76px)]"
    >
      {step === "sent" ? (
        <div role="status" className="flex items-center gap-3">
          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-lime/15 text-lime">
            <Check size={18} aria-hidden="true" />
          </span>
          <p id="fb-title" className="text-[15px] font-semibold text-foreground">Thanks, that really helps.</p>
        </div>
      ) : (
        <>
          <div className="flex items-start gap-3">
            <p id="fb-title" className="min-w-0 flex-1 pt-1.5 text-[15px] font-semibold text-foreground">How is Outlly so far?</p>
            <button
              type="button"
              aria-label="Not now"
              onClick={notNow}
              className="-mr-2 -mt-2 grid h-9 w-9 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring touch:h-11 touch:w-11"
            >
              <X size={16} aria-hidden="true" />
            </button>
          </div>
          <div role="group" aria-label="Rate Outlly from 1 to 5" className="mt-3 grid grid-cols-5 gap-1.5">
            {FEEDBACK_RATINGS.map((r, i) => {
              const Face = FACES[i];
              const on = rating === r.value;
              return (
                <button
                  key={r.value}
                  type="button"
                  aria-pressed={on}
                  aria-label={`${r.value} of 5, ${r.label}`}
                  onClick={() => pick(r.value)}
                  className={cn(
                    "flex min-h-[56px] flex-col items-center justify-center gap-1 rounded-2xl border px-1 py-1.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    on ? "border-lime bg-lime/15 text-foreground" : "border-border/70 text-muted-foreground hover:bg-foreground/[0.05] hover:text-foreground",
                  )}
                >
                  <Face size={20} aria-hidden="true" strokeWidth={on ? 2.4 : 1.8} />
                  <span aria-hidden="true" className={cn("text-[11px] leading-tight", on && "font-semibold")}>{r.label}</span>
                </button>
              );
            })}
          </div>
          {step === "more" && (
            <div className="mt-4">
              <p id="fb-tags" className="text-[13px] font-medium text-foreground">What would make it better? <span className="font-normal text-muted-foreground">(optional)</span></p>
              <div role="group" aria-labelledby="fb-tags" className="mt-2 flex flex-wrap gap-1.5">
                {FEEDBACK_TAGS.map((t) => {
                  const on = tags.includes(t.id);
                  return (
                    <button key={t.id} type="button" aria-pressed={on} onClick={() => toggle(t.id)} className={cn(chip, on ? "border-lime bg-lime/15 text-foreground" : "border-border/70 text-muted-foreground hover:bg-foreground/[0.05] hover:text-foreground")}>
                      {on && <Check size={14} aria-hidden="true" />}
                      {t.label}
                    </button>
                  );
                })}
              </div>
              <label htmlFor="fb-comment" className="mt-4 block text-[13px] font-medium text-foreground">
                Anything else? <span className="font-normal text-muted-foreground">(optional)</span>
              </label>
              <textarea
                id="fb-comment"
                value={comment}
                onChange={(e) => setComment(e.target.value.slice(0, FEEDBACK_COMMENT_MAX))}
                maxLength={FEEDBACK_COMMENT_MAX}
                rows={3}
                aria-describedby="fb-count"
                className="mt-1.5 w-full resize-none rounded-2xl border border-border/70 bg-background/60 px-3 py-2 text-[16px] text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring lg:text-[14px]"
              />
              <p id="fb-count" className="mt-1 text-right text-[12px] tabular-nums text-muted-foreground">
                {comment.length}/{FEEDBACK_COMMENT_MAX}
              </p>
              {error && (
                <p role="alert" className="mt-2 text-[13px] text-destructive">
                  {error}
                </p>
              )}
              <div className="mt-3 flex items-center gap-2">
                <button
                  type="button"
                  onClick={send}
                  disabled={busy}
                  className="h-11 rounded-full bg-lime px-5 text-[14px] font-semibold text-lime-foreground transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
                >
                  {busy ? "Sending..." : error ? "Retry" : "Send"}
                </button>
                <button
                  type="button"
                  onClick={notNow}
                  disabled={busy}
                  className="h-11 rounded-full px-4 text-[14px] font-medium text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
                >
                  Not now
                </button>
              </div>
            </div>
          )}
        </>
      )}
    </div>,
    document.body,
  );
}
