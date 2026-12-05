"use client";
import { useEffect, useSyncExternalStore } from "react";
import { ChevronDown, ChevronsDownUp, ChevronsUpDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * R1378: every panel on the Users page folds. The choice is kept per browser (one small JSON object in
 * localStorage), so the page opens the way it was left. A panel marked `phoneClosed` starts folded under 1024px,
 * where the page is one long column; CSS folds it before the script runs, so nothing jumps on load.
 */
const KEY = "outlly:admin:folds";
type Saved = Record<string, 0 | 1>;
let saved: Saved | null = null;
const subs = new Set<() => void>();
/** Which panels are on the page now, and whether each is open: what "Collapse all" works on. */
const live = new Map<string, boolean>();

function read(): Saved {
  if (saved) return saved;
  let v: unknown = null;
  try {
    v = JSON.parse(window.localStorage.getItem(KEY) ?? "{}");
  } catch {
    v = null;
  }
  saved = v && typeof v === "object" ? (v as Saved) : {};
  return saved;
}
function write(next: Saved) {
  saved = next;
  try {
    window.localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // Private mode or a full store: the choice still holds for this visit.
  }
  tell();
}
const tell = () => subs.forEach((f) => f());
const subscribe = (f: () => void) => {
  subs.add(f);
  return () => {
    subs.delete(f);
  };
};
const PHONE = "(max-width: 1023.98px)";
const subscribePhone = (f: () => void) => {
  const m = window.matchMedia(PHONE);
  m.addEventListener("change", f);
  return () => m.removeEventListener("change", f);
};
const isPhone = () => window.matchMedia(PHONE).matches;
const never = () => () => {};

export function Fold({ id, head, actions, children, className, phoneClosed = false, as: H = "h2", onOpenChange }: {
  /** Also the id of the title inside `head`, which names the section. */
  id: string;
  /** The badge and the title, drawn on the server. It sits inside the button, so it holds only inline elements. */
  head: React.ReactNode;
  actions?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  phoneClosed?: boolean;
  as?: "h2" | "h3";
  onOpenChange?: (open: boolean) => void;
}) {
  const stored = useSyncExternalStore(subscribe, () => read()[id] ?? null, () => null);
  const phone = useSyncExternalStore(subscribePhone, isPhone, () => false);
  const open = stored === null ? !(phoneClosed && phone) : stored === 1;
  // False for the one render that matches the server's HTML: there every panel counts as open, whatever was saved
  // and whatever the screen is. Telling the caller then would make a folded Storage panel ask the server anyway.
  const settled = useSyncExternalStore(never, () => true, () => false);
  useEffect(() => {
    live.set(id, open);
    tell();
    if (settled) onOpenChange?.(open);
    return () => {
      live.delete(id);
      tell();
    };
    // onOpenChange is read when the state changes, not tracked: callers pass an inline function.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, open, settled]);
  const toggle = () => write({ ...read(), [id]: open ? 0 : 1 });
  return (
    <section aria-labelledby={id} data-fold={open ? "open" : "closed"} className={className}>
      <div className="flex items-center gap-2">
        <H className="min-w-0 flex-1">
          <button
            type="button"
            aria-expanded={open}
            aria-controls={`${id}-body`}
            onClick={toggle}
            className="flex min-h-11 w-full items-center gap-3 rounded-2xl text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[hsl(var(--ring))]"
          >
            {head}
          </button>
        </H>
        {actions}
        {/* The same switch for a finger or a mouse. The title button above is the one the keyboard and screen readers get. */}
        <button type="button" tabIndex={-1} aria-hidden="true" aria-expanded={open} onClick={toggle} className="cx-round grid h-11 w-11 shrink-0 place-items-center rounded-full focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[hsl(var(--ring))]">
          <ChevronDown className={cn("size-[17px] transition-transform duration-200 motion-reduce:transition-none", open && "rotate-180")} strokeWidth={1.8} />
        </button>
      </div>
      <div id={`${id}-body`} hidden={!open} className={cn("pt-5", stored === null && phoneClosed && "max-lg:hidden")}>
        {children}
      </div>
    </section>
  );
}

/** One button that folds every panel on the page, or opens them all again when none is open. */
export function FoldAll() {
  const any = useSyncExternalStore(subscribe, () => [...live.values()].some(Boolean), () => true);
  const Icon = any ? ChevronsDownUp : ChevronsUpDown;
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      onClick={() => write({ ...read(), ...Object.fromEntries([...live.keys()].map((k) => [k, any ? 0 : 1] as const)) })}
    >
      <Icon className="h-4 w-4" aria-hidden />
      {any ? "Collapse all" : "Expand all"}
    </Button>
  );
}
