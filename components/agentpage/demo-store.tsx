"use client";
/**
 * R1450: the guided demo's state, shared by the demo itself, the use-case cards ("Try Demo") and the section bar.
 * It is a reducer in the visitor's tab (lib/marketing/agent-page.ts demoReducer) and a clock. No fetch, no server
 * action, no account: approving here cannot publish anything, because nothing here can reach a network.
 */
import { createContext, useContext, useEffect, useMemo, useReducer } from "react";
import { demoReducer, initialDemo, running, type DemoEvent, type DemoState } from "@/lib/marketing/agent-page";
import { reduced } from "@/lib/motion/prefs";
import { scrollPageTo } from "@/lib/motion/smooth";

/** How long the agent "works" on one step. Long enough to read the step, short enough not to hold anyone up. */
export const STEP_MS = 950;

const Ctx = createContext<{ state: DemoState; send: (e: DemoEvent) => void } | null>(null);

export function DemoProvider({ children }: { children: React.ReactNode }) {
  const [state, send] = useReducer(demoReducer, undefined, () => initialDemo());
  const live = running(state);
  useEffect(() => {
    if (!live) return;
    const id = window.setTimeout(() => send({ type: "tick" }), reduced() ? 500 : STEP_MS);
    return () => window.clearTimeout(id);
  }, [live, state.cursor]);
  const value = useMemo(() => ({ state, send }), [state]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useDemo() {
  const v = useContext(Ctx);
  if (!v) throw new Error("useDemo outside DemoProvider");
  return v;
}

/** Glide to a section of this page through the site's one scroll engine. Reduced motion jumps. */
export function glideTo(id: string, gap = 88) {
  const el = document.getElementById(id);
  if (!el) return;
  scrollPageTo(Math.max(0, el.getBoundingClientRect().top + window.scrollY - gap), reduced());
}

/** For <a href="#id">: glide instead of jumping, and keep the link a real link when JavaScript is off. */
export const glideClick = (id: string) => (e: React.MouseEvent) => {
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  e.preventDefault();
  glideTo(id);
};
