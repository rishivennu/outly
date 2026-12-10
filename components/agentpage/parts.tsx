/**
 * R1450: small pieces the Outlly Agent page's sections share. No hooks here, so both server and client files can
 * use them.
 */
import { Fragment } from "react";
import { Coffee, Flower2, LampDesk, Play, type LucideIcon } from "lucide-react";
import { STATUS_LABEL, type StepStatus, type ThumbId } from "@/lib/marketing/agent-page";
import { cn } from "@/lib/utils";
import s from "./agent.module.css";

/** A checklist mark, the way a console writes one: [ ] waiting, a turning bar while it works, [x] done, [!] needs you, [?] asks you, [-] skipped. */
const STATUS_MARK: Record<Exclude<StepStatus, "progress">, string> = { waiting: "[ ]", done: "[x]", attention: "[!]", approval: "[?]", skipped: "[-]" };

export function Mark({ status }: { status: StepStatus }) {
  return (
    <span className={s.mark} aria-hidden="true">
      {status === "progress" ? (
        <>
          [
          <span className={s.spinner}>
            <span>{"|/-\\"}</span>
          </span>
          ]
        </>
      ) : (
        STATUS_MARK[status]
      )}
    </span>
  );
}

/** A status as a mark and its name: never colour alone. `quiet` keeps only the mark on phones (the name stays for screen readers). */
export function StatusChip({ status, quiet, className }: { status: StepStatus; quiet?: boolean; className?: string }) {
  return (
    <span className={cn(s.status, className)} data-s={status}>
      <Mark status={status} />
      <span className={quiet ? "max-md:sr-only" : undefined}>{STATUS_LABEL[status]}</span>
    </span>
  );
}

const THUMB_ICON: Record<ThumbId, LucideIcon> = { desk: LampDesk, product: Coffee, client: Flower2 };
const THUMB_ALT: Record<ThumbId, string> = { desk: "Sample video: a desk reset", product: "Sample video: a pour-over coffee set", client: "Sample video: a florist's spring launch" };

/** The sample video's cover. Drawn, not a photo: there is no real video behind the demo. */
export function Thumb({ kind, length, className }: { kind: ThumbId; length?: string; className?: string }) {
  const Icon = THUMB_ICON[kind];
  return (
    <div className={cn(s.thumb, className)} data-t={kind} role="img" aria-label={THUMB_ALT[kind]}>
      <Icon className="h-[40%] w-[40%]" strokeWidth={1.2} aria-hidden="true" />
      <span className="absolute left-1.5 top-1.5 z-[1] grid h-5 w-5 place-items-center rounded-full bg-white/90 text-black" aria-hidden="true">
        <Play className="h-2.5 w-2.5 fill-current" />
      </span>
      {length && <span className="absolute bottom-1.5 right-1.5 z-[1] rounded-md bg-black/65 px-1.5 text-[11px] font-semibold tabular-nums text-white">{length}</span>}
    </div>
  );
}

/** "Demo" / "Sample data" / "Example": the label that says a thing on this page is not live. */
export function Tag({ children, className }: { children: React.ReactNode; className?: string }) {
  return <span className={cn(s.tag, className)}>{children}</span>;
}

/**
 * A section's opening: the line coming down from the section before, a numbered tag, the headline, one line under it.
 * ScrollFx.tsx plays it in when it scrolls into view (data-fx="head"): the line draws down, the tag wipes on and the
 * headline's words rise out of their masks one after another. Each word sits in its own mask (s.word); the text is
 * the same words in the same order, so the heading reads and indexes exactly as before.
 */
export function Head({ no, eyebrow, title, body, id }: { no: string; eyebrow: string; title: string; body?: string; id: string }) {
  return (
    <div className={s.head} data-fx="head">
      <span className={s.conn} aria-hidden="true">
        <i />
      </span>
      <p className={s.nodeTag}>
        <b>{no}</b>
        <span aria-hidden="true"> / </span>
        {eyebrow}
      </p>
      <h2 id={id} className={cn("display", s.h2)}>
        {title.split(" ").map((w, i) => (
          <Fragment key={i}>
            {i > 0 && " "}
            <span className={s.word}>
              <span>{w}</span>
            </span>
          </Fragment>
        ))}
      </h2>
      {body && <p className={s.sub}>{body}</p>}
    </div>
  );
}

/** Initials in a box, for the sample people. */
export function Avatar({ name, className }: { name: string; className?: string }) {
  const initials = name.split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase();
  return (
    <span aria-hidden="true" className={cn(s.mono, "grid h-9 w-9 shrink-0 place-items-center border border-white/20 text-[11.5px] font-bold text-white/85", className)}>
      {initials}
    </span>
  );
}
