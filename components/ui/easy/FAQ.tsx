"use client";
/* Ported from EasyUI (https://easyui.site), MIT License, Copyright (c) 2026 Suraj Maurya.
   Adapted for Outlly in R1288: Outlly tokens, imports and formatting. */
import * as React from "react";
import { Plus } from "lucide-react";
import { Reveal } from "@/components/marketing/Reveal";
import { cn } from "@/lib/utils";
import type * as Moving from "./FAQMotion";

export interface FAQItem {
  id: string;
  question: string;
  answer: React.ReactNode;
}

export interface FAQProps {
  items: FAQItem[];
  allowMultiple?: boolean;
  defaultOpen?: string[];
  /** Fires when an answer opens. */
  onOpen?: (id: string) => void;
  /** Landing: each question rises in turn on scroll (the reveal engine). */
  reveal?: boolean;
  className?: string;
}

// R1356: framer-motion only arrives with the FAQ's moving parts (FAQMotion.tsx), fetched once per page view, never at
// first load. Until then each row renders the very markup framer renders for a row at rest.
type Parts = typeof Moving;
let fetching: Promise<Parts> | null = null;
const loadParts = () =>
  (fetching ??= import("./FAQMotion").catch((err) => {
    fetching = null;
    throw err;
  }));

/** At rest, exactly as framer renders the moving mark (FAQMotion.tsx) at rest: the server HTML is unchanged. */
export function StillMark({ on, className }: { on: boolean; className: string }) {
  return (
    <span aria-hidden="true" className={className} style={{ transform: on ? "rotate(45deg)" : "none" }}>
      <Plus className="h-4 w-4" />
    </span>
  );
}

/** At rest, exactly as framer renders the moving answer (FAQMotion.tsx) at rest. */
export function StillBody({ id, head, on, children }: { id: string; head: string; on: boolean; children: React.ReactNode }) {
  return (
    <div id={id} role="region" aria-labelledby={head} inert={!on} className="overflow-hidden" style={on ? { height: "auto", opacity: 1 } : { height: "0px", opacity: 0 }}>
      {children}
    </div>
  );
}

/**
 * The FAQ accordion: one answer open at a time unless `allowMultiple`, a spring on the real height, and the
 * plus turning into a lime close mark. Closed answers stay in the page (find-in-page and crawlers still see
 * them) but are inert, so their links are not in the tab order. Each row is `#faq-<id>` for deep links.
 */
export function FAQ({ items, allowMultiple = false, defaultOpen, onOpen, reveal = false, className }: FAQProps) {
  const [open, setOpen] = React.useState<string[]>(defaultOpen ?? []);
  const base = React.useId();
  // R1356: the moving parts load a screen and a half before the FAQ comes into view (or as soon as the visitor reaches
  // for a question). A question tapped before they land waits for them, so the first answer opens like every other.
  const [parts, setParts] = React.useState<Parts | null>(null);
  const waiting = React.useRef<string | null>(null);
  const first = React.useRef<HTMLDivElement>(null);

  const flip = (id: string) => {
    const opening = !open.includes(id);
    setOpen((o) => (o.includes(id) ? o.filter((x) => x !== id) : allowMultiple ? [...o, id] : [id]));
    if (opening) onOpen?.(id);
  };
  const want = () => {
    loadParts().then((m) => setParts(m), () => {
      // Offline or a failed chunk: the answer still opens, just without the motion.
      if (waiting.current) flip(waiting.current);
      waiting.current = null;
    });
  };
  const toggle = (id: string) => {
    if (parts) return flip(id);
    waiting.current = id;
    want();
  };
  React.useEffect(() => {
    if (!parts || !waiting.current) return;
    const id = waiting.current;
    waiting.current = null;
    flip(id); // the moving parts are mounted at rest now, so this change plays the spring
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [parts]);
  React.useEffect(() => {
    const el = first.current;
    if (!el || parts) return;
    if (typeof IntersectionObserver === "undefined") return want();
    const io = new IntersectionObserver((e) => {
      if (!e.some((x) => x.isIntersecting)) return;
      io.disconnect();
      want();
    }, { rootMargin: "150% 0px 150% 0px" });
    io.observe(el);
    return () => io.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [parts]);

  const rows = items.map((item, i) => {
    const on = open.includes(item.id);
    const head = `${base}-h-${item.id}`;
    const body = `${base}-b-${item.id}`;
    const mark = cn("grid h-7 w-7 shrink-0 place-items-center rounded-full transition-colors duration-300", on ? "bg-lime text-[hsl(var(--lime-foreground))]" : "bg-secondary text-muted-foreground");
    const answer = <div className="max-w-prose pb-6 pr-11 text-[15px] leading-relaxed text-muted-foreground">{item.answer}</div>;
    return (
      <div key={item.id} ref={i === 0 ? first : undefined} id={`faq-${item.id}`} className="scroll-mt-28 border-b border-border">
        <h3>
          <button
            id={head}
            type="button"
            aria-expanded={on}
            aria-controls={body}
            onClick={() => toggle(item.id)}
            onPointerEnter={parts ? undefined : want}
            onFocus={parts ? undefined : want}
            className="group flex min-h-11 w-full items-start gap-4 rounded-xl py-5 text-left text-[17px] font-medium tracking-tight outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]"
          >
            <span className="flex-1 text-pretty">{item.question}</span>
            {parts ? <parts.FaqMark on={on} className={mark} /> : <StillMark on={on} className={mark} />}
          </button>
        </h3>
        {parts ? (
          <parts.FaqBody id={body} head={head} on={on}>
            {answer}
          </parts.FaqBody>
        ) : (
          <StillBody id={body} head={head} on={on}>
            {answer}
          </StillBody>
        )}
      </div>
    );
  });

  return reveal ? (
    <Reveal stagger y={18} className={cn("border-t border-border", className)}>
      {rows}
    </Reveal>
  ) : (
    <div className={cn("border-t border-border", className)}>{rows}</div>
  );
}
