"use client";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { idleFor } from "@/lib/client/idle";
import { applyPatch, type Board, type BoardPatch } from "@/lib/live-counts/types";
import { CHEERED_MAX, parseCheered, type Link } from "@/lib/live-counts/view-core";

/* R1629 Outlly Live, in the browser. One stream per open page (server-sent events); when the stream cannot be held,
   the board is asked for every 30 seconds instead. Neither asks a platform anything: both read what the sync stored.
   Nothing here invents a number: the screen only changes when the server sends a different board. */

const POLL_MS = 30_000;
const STREAM_AGAIN_MS = 90_000;
/** A page nobody touched for this long stops listening (Live Studio, which is there to be watched, does not). */
const AWAY_MS = 30 * 60_000;

/* The tab bar's dot pulses only while a stream is really open. */
let on = false;
const subs = new Set<() => void>();
const setOn = (v: boolean) => {
  if (on === v) return;
  on = v;
  subs.forEach((f) => f());
};
const sub = (f: () => void) => {
  subs.add(f);
  return () => {
    subs.delete(f);
  };
};
export const useLiveOn = () => useSyncExternalStore(sub, () => on, () => false);

export function useLiveBoard(initial: Board, post: string | null, watch: boolean) {
  const [board, setBoard] = useState(initial);
  const [link, setLink] = useState<Link>("refresh");
  const now = useRef(board);
  const postRef = useRef(post);
  postRef.current = post;
  const watchRef = useRef(watch);
  watchRef.current = watch;
  const kick = useRef<() => void>(() => {});

  useEffect(() => {
    let es: EventSource | null = null;
    let poll: ReturnType<typeof setInterval> | null = null;
    let again: ReturnType<typeof setTimeout> | null = null;
    let gone = false;
    let fails = 0;
    let paused = false;
    const put = (b: Board) => {
      now.current = b;
      setBoard(b);
    };
    const query = () => {
      const q = new URLSearchParams({ rev: now.current.rev });
      if (postRef.current) q.set("post", postRef.current);
      return q.toString();
    };
    const ask = async () => {
      try {
        const r = await fetch(`/api/live/board?${query()}`, { cache: "no-store", credentials: "same-origin" });
        if (gone) return;
        if (r.status === 401) return stop("offline");
        if (!r.ok) return;
        const j = (await r.json()) as Board | { same: true };
        if (gone) return;
        if (!("same" in j)) put(j);
        if (!es) setLink("refresh");
      } catch {
        if (!gone && !es) setLink(navigator.onLine === false ? "offline" : "refresh");
      }
    };
    const closeStream = () => {
      es?.close();
      es = null;
      setOn(false);
    };
    const stopPoll = () => {
      if (poll) clearInterval(poll);
      poll = null;
    };
    const startPoll = () => {
      if (!poll) poll = setInterval(() => void ask(), POLL_MS);
    };
    const stop = (to: Link) => {
      closeStream();
      stopPoll();
      if (again) clearTimeout(again);
      again = null;
      setLink(to);
    };
    const open = () => {
      if (gone || es || paused || document.visibilityState !== "visible") return;
      if (typeof EventSource === "undefined") {
        startPoll();
        return;
      }
      const s = new EventSource(`/api/live/stream?${query()}`);
      es = s;
      s.onopen = () => {
        if (es !== s) return;
        fails = 0;
        stopPoll();
        setOn(true);
        setLink("live");
      };
      s.addEventListener("board", (e) => {
        if (es === s) put(JSON.parse((e as MessageEvent<string>).data) as Board);
      });
      s.addEventListener("patch", (e) => {
        if (es === s) put(applyPatch(now.current, JSON.parse((e as MessageEvent<string>).data) as BoardPatch));
      });
      // The server ends a stream after ten minutes; the next one starts from the board on the screen.
      s.addEventListener("renew", () => {
        if (es !== s) return;
        closeStream();
        open();
      });
      const fallBack = () => {
        if (es !== s) return;
        closeStream();
        setLink(navigator.onLine === false ? "offline" : "refresh");
        void ask();
        startPoll();
        if (again) clearTimeout(again);
        again = setTimeout(open, STREAM_AGAIN_MS);
      };
      s.addEventListener("retry", fallBack);
      s.onerror = () => {
        if (es !== s) return;
        fails++;
        setOn(false);
        // Closed for good (the server said no), or it keeps failing: read the board on a timer and try the stream later.
        if (s.readyState === 2 || fails >= 3) fallBack();
        else setLink(navigator.onLine === false ? "offline" : "refresh");
      };
    };
    const resume = () => {
      if (gone) return;
      paused = false;
      setLink("refresh");
      void ask();
      open();
    };
    const seen = () => {
      if (document.visibilityState !== "visible") return stop("hidden");
      resume();
    };
    const online = () => document.visibilityState === "visible" && !paused && resume();
    const offline = () => stop("offline");
    const touched = () => paused && resume();
    const away = setInterval(() => {
      if (!paused && !watchRef.current && document.visibilityState === "visible" && idleFor() > AWAY_MS) {
        paused = true;
        stop("paused");
      }
    }, 60_000);
    kick.current = () => {
      // The open post changed: the stream tells the sync which post is on the screen.
      if (gone || paused || document.visibilityState !== "visible") return;
      closeStream();
      open();
    };
    document.addEventListener("visibilitychange", seen);
    window.addEventListener("online", online);
    window.addEventListener("offline", offline);
    for (const e of ["pointerdown", "keydown"]) window.addEventListener(e, touched, { passive: true });
    open();
    return () => {
      gone = true;
      clearInterval(away);
      stop("hidden");
      document.removeEventListener("visibilitychange", seen);
      window.removeEventListener("online", online);
      window.removeEventListener("offline", offline);
      for (const e of ["pointerdown", "keydown"]) window.removeEventListener(e, touched);
    };
  }, []);

  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    kick.current();
  }, [post]);

  return { board, link };
}

/* Milestones already celebrated on this device, so each one is celebrated once (other tabs included). */
const CHEERED = "outlly:live:cheered";
export function useCheered() {
  const read = useCallback((): Set<string> => {
    try {
      return new Set(parseCheered(window.localStorage.getItem(CHEERED)));
    } catch {
      return new Set();
    }
  }, []);
  const add = useCallback(
    (key: string): boolean => {
      const had = read();
      if (had.has(key)) return false;
      had.add(key);
      try {
        window.localStorage.setItem(CHEERED, JSON.stringify([...had].slice(-CHEERED_MAX)));
      } catch {
        /* private mode: celebrated for this page only */
      }
      return true;
    },
    [read],
  );
  return { read, add };
}

/** A clock for "3 min ago": the server's time at first, so the first paint matches, then the browser's every 20 s. */
export function useNow(start: number, every = 20_000) {
  const [t, setT] = useState(start);
  useEffect(() => {
    setT(Date.now());
    const id = setInterval(() => document.visibilityState === "visible" && setT(Date.now()), every);
    return () => clearInterval(id);
  }, [every]);
  return t;
}

/** A yes/no kept on this device (Live Studio's sound and vibration). */
export function useKept(key: string, initial: boolean) {
  const [v, setV] = useState(initial);
  useEffect(() => {
    try {
      const s = window.localStorage.getItem(key);
      if (s !== null) setV(s === "1");
    } catch {
      /* stays the default */
    }
  }, [key]);
  const set = useCallback(
    (next: boolean) => {
      setV(next);
      try {
        window.localStorage.setItem(key, next ? "1" : "0");
      } catch {
        /* this page only */
      }
    },
    [key],
  );
  return [v, set] as const;
}
