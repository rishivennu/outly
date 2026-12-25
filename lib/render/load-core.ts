/**
 * R1585: how much video rendering Outlly's servers did in the last 7 days against the 7 days before, so a
 * device-rendering rollout is checked against what really happened rather than a guess. Plain arithmetic over rows
 * the server already keeps (finished Editor exports and Shorts Clipper's render records); nothing new is collected.
 * An Editor export made on a device sends nothing to Outlly, so it cannot be counted here.
 */

export const WEEK_MS = 7 * 86_400_000;

export interface WeekLoad {
  /** Editor exports the servers finished. */
  editorExports: number;
  /** Seconds the servers spent on them, start to finish. */
  editorSeconds: number;
  /** Shorts Clipper clips the servers made. */
  serverClips: number;
  serverClipSeconds: number;
  /** Clips the creator's own device or tab made and reported. */
  deviceClips: number;
}
export interface RenderLoad {
  now: WeekLoad;
  before: WeekLoad;
}
export const NO_WEEK: WeekLoad = { editorExports: 0, editorSeconds: 0, serverClips: 0, serverClipSeconds: 0, deviceClips: 0 };

/** The two windows: [from, mid) is the 7 days before, [mid, to) the last 7 days. */
export function loadWindows(at: number): { from: number; mid: number; to: number } {
  return { from: at - 2 * WEEK_MS, mid: at - WEEK_MS, to: at };
}

/** What one "clip rendered" record says: who made it, and how long the server took when it was the server. */
export function readClipRecord(data: string | null | undefined): { server: boolean; seconds: number } {
  if (!data) return { server: false, seconds: 0 };
  try {
    const o = JSON.parse(data) as { executor?: unknown; ms?: unknown };
    const server = o?.executor === "server";
    const ms = typeof o?.ms === "number" && Number.isFinite(o.ms) && o.ms > 0 ? o.ms : 0;
    return { server, seconds: server ? ms / 1000 : 0 };
  } catch {
    return { server: false, seconds: 0 };
  }
}

export function sumWeek(exports: { startedAt: Date | null; finishedAt: Date | null }[], clips: { data: string | null }[]): WeekLoad {
  const w = { ...NO_WEEK };
  for (const e of exports) {
    w.editorExports += 1;
    if (e.startedAt && e.finishedAt) w.editorSeconds += Math.max(0, (e.finishedAt.getTime() - e.startedAt.getTime()) / 1000);
  }
  for (const c of clips) {
    const r = readClipRecord(c.data);
    if (r.server) {
      w.serverClips += 1;
      w.serverClipSeconds += r.seconds;
    } else w.deviceClips += 1;
  }
  w.editorSeconds = Math.round(w.editorSeconds);
  w.serverClipSeconds = Math.round(w.serverClipSeconds);
  return w;
}

/** Seconds of server work in words: "none", "under a minute", "12 min", "3 h 10 min". */
export function workText(seconds: number): string {
  if (!(seconds > 0)) return "none";
  if (seconds < 60) return "under a minute";
  const min = Math.round(seconds / 60);
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}

/** How a count compares with the week before, in words. */
export function againstBefore(now: number, before: number): string {
  if (now === before) return before === 0 ? "none the week before either" : "the same as the week before";
  return `${now < before ? "down" : "up"} from ${before} the week before`;
}

/** The server's whole rendering time in a week, in seconds. */
export function serverSeconds(w: WeekLoad): number {
  return w.editorSeconds + w.serverClipSeconds;
}

/** Of the clips made in a week, the share the creators' own devices made (0 to 100), or null with no clips. */
export function deviceClipShare(w: WeekLoad): number | null {
  const all = w.serverClips + w.deviceClips;
  return all ? Math.round((w.deviceClips / all) * 100) : null;
}
