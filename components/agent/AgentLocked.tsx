import Link from "next/link";
import { CARD } from "./bits";

const POINTS = [
  "Turns one instruction into steps: captions per platform, checks, a draft, a schedule.",
  "Asks before anything is published, scheduled or sent, and shows exactly what will go out.",
  "Sorts comments, drafts replies from your verified brand facts and sends risky ones to you.",
  "Shows each step's real status, with a Stop button that halts everything.",
];

/** What someone without the agent sees: what it does and where to get it. No sample runs, no numbers. */
export function AgentLocked({ reason, aiOff }: { reason: string | null; aiOff: boolean }) {
  return (
    <section className={`${CARD} mt-6 max-w-2xl`} aria-labelledby="agent-locked">
      <h2 id="agent-locked" className="text-[17px] font-semibold tracking-tight">{aiOff ? "AI features are off for this account" : "The Agent is not on your plan"}</h2>
      {reason && <p className="mt-2 text-sm text-muted-foreground">{reason}</p>}
      <ul className="mt-4 space-y-1.5 text-[13px] leading-relaxed text-muted-foreground">
        {POINTS.map((p) => (
          <li key={p} className="flex gap-2"><span aria-hidden className="mt-[7px] h-1.5 w-1.5 shrink-0 rounded-full bg-lime" />{p}</li>
        ))}
      </ul>
      {!aiOff && (
        <Link href="/billing" className="mt-5 inline-flex min-h-11 items-center rounded-full bg-foreground px-4 text-sm font-medium text-background hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">See plans</Link>
      )}
    </section>
  );
}
