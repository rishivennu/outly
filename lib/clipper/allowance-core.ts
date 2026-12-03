/**
 * R1366: ready-to-post clips are a paid-plan allowance of SOURCE minutes a month. Pure and client-safe: the server
 * (lib/clipper/allowance.ts) and the upload screen build the same sentence from the same numbers.
 */
export type ServerClipState = "on" | "off" | "plan" | "quota";

export interface ClipAllowance {
  limit: number;
  used: number;
  left: number;
  period: string;
  resetsAt: string;
  planSlug: string;
  planName: string;
  upgrade: { slug: string; name: string; clipMinutes: number } | null;
}

export interface ServerClips extends ClipAllowance {
  state: ServerClipState;
  need: number;
  held: boolean;
  line: string;
}

export const minutesFor = (durationSec: number | null | undefined): number =>
  typeof durationSec === "number" && Number.isFinite(durationSec) && durationSec > 0 ? Math.max(1, Math.ceil(durationSec / 60)) : 1;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "1 Jan", in UTC like the period itself. */
export const resetDay = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "the 1st" : `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
};

const mins = (n: number) => `${n} clip minute${n === 1 ? "" : "s"}`;

/**
 * Decides the state and the one sentence for an account (job omitted: need 0) or for one job. A job that already
 * holds its minutes is "on" whatever the meter says, because its edits and re-renders are free.
 */
export function serverClipsOf(a: ClipAllowance, o: { rendererOn: boolean; job?: { durationSec: number | null; clipMinutes: number } }): ServerClips {
  const held = !!o.job && o.job.clipMinutes > 0;
  const need = o.job ? (held ? o.job.clipMinutes : minutesFor(o.job.durationSec)) : 0;
  const reset = `The meter resets on ${resetDay(a.resetsAt)}.`;
  const up = a.upgrade ? ` ${a.upgrade.name} has ${a.upgrade.clipMinutes} clip minutes a month.` : "";
  const out = (state: ServerClipState, line: string): ServerClips => ({ ...a, state, need, held, line });
  if (!o.rendererOn) return out("off", "Ready-to-post clips are paused on our servers right now. You can still find the moments and export them from this tab.");
  if (held) return out("on", "This video's minutes are already counted, so edits and re-renders are free.");
  if (a.limit <= 0)
    return out("plan", a.upgrade
      ? `Ready-to-post clips are on paid plans, from ${a.upgrade.name} with ${a.upgrade.clipMinutes} minutes of video a month. On ${a.planName} you can still find the moments and export them from this tab.`
      : `Ready-to-post clips are not part of ${a.planName}. You can still find the moments and export them from this tab.`);
  if (o.job) {
    const video = `This ${need} minute video`;
    if (need > a.left) return out("quota", `${video} needs ${need} of your ${mins(a.left)} left this month. ${reset}${up}`);
    return out("on", `${video} uses ${need} of your ${mins(a.left)} left this month. Edits and re-renders are free.`);
  }
  if (a.left <= 0) return out("quota", `You have used all ${a.limit} clip minutes this month. ${reset}${up}`);
  return out("on", `${a.used} of ${a.limit} clip minutes used this month. ${reset}`);
}
