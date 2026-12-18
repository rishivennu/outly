"use client";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { api } from "@/lib/client/api";
import { track } from "@/lib/analytics/track";
import type { GlassIntroState, GlassSource, UiState, UiStyle } from "@/lib/ui-style";
import { hasWebGL2, preloadGlass } from "./lazy";
import { beginTurn, canTurn, warmTurn } from "./turn";

export interface UiStyleCtx {
  style: UiStyle;
  /** Whether the admin offers the glass at all. */
  offer: boolean;
  busy: boolean;
  /** Whether the "Try Liquid Glass" card may show. Cleared the moment it is answered or the glass is picked. */
  intro: boolean;
  /** Switch now; the page follows at once and the pick is saved to the account. Rejects (ApiError) if the server says no. */
  set: (style: UiStyle, source: GlassSource) => Promise<UiStyle>;
  /** The card's outcome: hides it now, remembers it on the account. Never rejects. */
  introDone: (state: GlassIntroState) => Promise<void>;
}

const Ctx = createContext<UiStyleCtx | null>(null);
/** Tabs of the same person keep the same look. */
const CHANNEL = "outlly:ui";

/**
 * R1501: one source of truth for classic or Liquid Glass in the browser. The server picks the first render (uiFor);
 * after that Settings and the intro card read and write here, so the glass arrives or leaves on the page that is
 * open, with no reload. While the glass is on, its code is fetched once the page is idle (preloadGlass), so the first
 * button that draws it does not wait; on classic none of it is ever requested.
 */
export function UiStyleProvider({ initial, children, save, channel = CHANNEL }: {
  initial: UiState;
  children: React.ReactNode;
  /** R1522: where a pick is kept. Default: the creator's account (/api/me/ui). The admin console keeps its own (a cookie). */
  save?: (style: UiStyle) => Promise<UiStyle>;
  /** R1522: the BroadcastChannel its tabs share, so the console and the studio never flip each other. */
  channel?: string;
}) {
  const [style, setStyle] = useState<UiStyle>(initial.style);
  const [intro, setIntro] = useState(initial.intro);
  const [busy, setBusy] = useState(false);
  const chan = useRef<BroadcastChannel | null>(null);

  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return;
    const c = new BroadcastChannel(channel);
    c.onmessage = (e: MessageEvent<{ style?: UiStyle }>) => {
      if (e.data?.style === "classic" || e.data?.style === "glass") setStyle(e.data.style);
    };
    chan.current = c;
    return () => {
      c.close();
      chan.current = null;
    };
  }, [channel]);

  // The page's own marker, for CSS and for anything outside this tree (the admin's View as, QA).
  useEffect(() => {
    const root = document.documentElement;
    if (style === "glass") root.dataset.ui = "glass";
    else delete root.dataset.ui;
    return () => void delete root.dataset.ui;
  }, [style]);

  useEffect(() => {
    if (style !== "glass" || !hasWebGL2()) return;
    const idle = (cb: () => void) => (typeof window.requestIdleCallback === "function" ? window.requestIdleCallback(cb, { timeout: 2500 }) : setTimeout(cb, 600));
    // R1503: the Sweep too, so a theme pick (no job to wait on) turns at once.
    idle(() => {
      preloadGlass();
      warmTurn();
    });
  }, [style]);

  /** The change being saved: a second one asked for meanwhile (the card and Settings at once) gets its answer. */
  const pending = useRef<Promise<UiStyle> | null>(null);
  const set = useCallback((next: UiStyle, source: GlassSource) => {
    if (pending.current) return pending.current;
    const run = async () => {
      const prev = style;
      // R1503: where the Sweep can play, the studio turns to the new look behind it once the account has saved it, a
      // ring out of the choice that was pressed (so a refused change never turns anything). Anywhere else it changes
      // at once and is put back if the save fails, as before.
      const turn = canTurn(true) ? beginTurn({ always: true }) : null;
      if (!turn) setStyle(next);
      setBusy(true);
      try {
        const r = save ? { style: await save(next) } : await api<{ style: UiStyle }>("/api/me/ui", { method: "POST", json: { style: next } });
        if (!save && prev !== r.style) track("ui_style_changed", { from: prev, to: r.style, source });
        // The other tabs follow now, not after this one's turn.
        chan.current?.postMessage({ style: r.style });
        const apply = () => {
          if (r.style === "glass") setIntro(false);
          setStyle(r.style);
        };
        if (turn && r.style !== prev) await turn(apply).catch(apply);
        else apply();
        return r.style;
      } catch (e) {
        setStyle(prev);
        throw e;
      } finally {
        setBusy(false);
      }
    };
    const p = run();
    pending.current = p;
    const done = () => void (pending.current = null);
    p.then(done, done);
    return p;
  }, [style, save]);

  const introDone = useCallback(async (state: GlassIntroState) => {
    setIntro(false);
    try {
      await api("/api/me/ui/intro", { method: "POST", json: { state } });
    } catch {
      // Gone for this visit either way; the account keeps the old answer and a later visit may ask again.
    }
  }, []);

  const value = useMemo<UiStyleCtx>(() => ({ style, offer: initial.offer, busy, intro, set, introDone }), [style, initial.offer, busy, intro, set, introDone]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** The glass state, or null outside the studio (admin, marketing): those stay classic. */
export function useUiStyle(): UiStyleCtx | null {
  return useContext(Ctx);
}

const noop = () => () => {};
/** False on the server and while the page hydrates, true after: glass pieces only ever mount in the browser. */
export const useAfterHydration = () => useSyncExternalStore(noop, () => true, () => false);

/**
 * R1501: whether glass pieces should draw here and now. False outside the provider, on classic, without WebGL2 (the
 * kit would draw nothing; the page stays fully classic), on the server and during hydration, so a classic page and the first paint of a glass page are byte for byte the classic markup.
 */
export function useGlass(): boolean {
  const c = useContext(Ctx);
  const live = useAfterHydration();
  return live && c?.style === "glass" && hasWebGL2();
}
