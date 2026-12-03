/**
 * R1366: the plan allowance as the Clipper screens say it. Ready-to-post clips (made on Outlly's servers) are on paid
 * plans with a monthly allowance of source minutes; without them a job still finds the moments and exports from the
 * tab. Pure and client-safe; the server's view fields are read defensively, like the R1361 ones.
 */
import { minutesFor, resetDay, type ServerClipState, type ServerClips } from "@/lib/clipper/allowance-core";
import type { RenderHost } from "@/lib/clipper/jobs";

export { minutesFor, type ServerClipState };
export type ServerClipsView = Pick<ServerClips, "state" | "limit" | "used" | "left" | "resetsAt" | "planName" | "upgrade" | "need" | "held" | "line">;
export type RenderHostView = RenderHost;

type Loose = Record<string, unknown>;
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const STATES: readonly string[] = ["on", "off", "plan", "quota"];

export function liveServerClips(v: unknown): ServerClipsView | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Loose;
  if (typeof o.state !== "string" || !STATES.includes(o.state)) return null;
  const up = o.upgrade && typeof o.upgrade === "object" ? (o.upgrade as Loose) : null;
  const limit = Math.max(0, num(o.limit));
  const used = Math.max(0, num(o.used));
  return {
    state: o.state as ServerClipState,
    limit,
    used,
    left: typeof o.left === "number" && Number.isFinite(o.left) ? Math.max(0, o.left) : Math.max(0, limit - used),
    resetsAt: typeof o.resetsAt === "string" ? o.resetsAt : "",
    planName: typeof o.planName === "string" ? o.planName : "",
    upgrade: up && typeof up.name === "string" && typeof up.slug === "string" ? { slug: up.slug, name: up.name, clipMinutes: num(up.clipMinutes) } : null,
    need: Math.max(0, num(o.need)),
    held: o.held === true,
    line: typeof o.line === "string" ? o.line.trim() : "",
  };
}

export function liveRenderHost(v: unknown): RenderHostView | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Loose;
  const mode = o.mode === "off" || o.mode === "inline" || o.mode === "job" ? o.mode : null;
  if (!mode) return null;
  const worker = o.worker === "starting" || o.worker === "alive" ? o.worker : "idle";
  return { mode, worker };
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** The server's "1 Jan" (UTC, like the period); empty when it sent no usable date. */
export const resetWords = (iso: string): string => (Number.isFinite(Date.parse(iso)) ? resetDay(iso) : "");

/** The server's account sentence: "14 of 60 clip minutes used this month. The meter resets on 1 Jan." */
export function meterLine(sc: Pick<ServerClipsView, "used" | "limit" | "resetsAt">): string {
  const d = resetWords(sc.resetsAt);
  return `${Math.min(sc.used, sc.limit)} of ${plural(sc.limit, "clip minute")} used this month.${d ? ` The meter resets on ${d}.` : ""}`;
}

export const PLAN_LINE = "Ready-to-post clips are on paid plans. You can still find the best moments and export them from this tab.";

export interface Upgrade { label: string; href: string }
export const upgradeFor = (sc: Pick<ServerClipsView, "upgrade"> | null): Upgrade => ({ label: sc?.upgrade ? `Upgrade to ${sc.upgrade.name}` : "See plans", href: "/billing" });

export type UploadNote =
  | { kind: "hidden" }
  | { kind: "plan"; line: string; upgrade: Upgrade }
  | { kind: "meter"; meter: string; video: string | null; over: string | null; upgrade: Upgrade | null };

/** What the upload screen says about the allowance, before and after a video is picked. "off" says nothing here. */
export function uploadNote(sc: ServerClipsView | null, durationSec?: number | null): UploadNote {
  if (!sc || sc.state === "off") return { kind: "hidden" };
  if (sc.state === "plan" || sc.limit <= 0) return { kind: "plan", line: PLAN_LINE, upgrade: upgradeFor(sc) };
  const n = typeof durationSec === "number" && durationSec > 0 ? minutesFor(durationSec) : null;
  const over = n !== null ? n > sc.left : sc.left <= 0;
  const overLine = !over
    ? null
    : sc.left <= 0
      ? "No clip minutes are left this month, so this video will get its moments to export from this tab instead of ready-to-post clips."
      : `Only ${plural(sc.left, "clip minute")} ${sc.left === 1 ? "is" : "are"} left this month, so this video will get its moments to export from this tab instead of ready-to-post clips.`;
  return { kind: "meter", meter: meterLine(sc), video: n !== null ? `This video will use ${plural(n, "minute")}.` : null, over: overLine, upgrade: over ? upgradeFor(sc) : null };
}

/** The one line over the review screen and the editor when this job's clips are not made on the server because of the plan. */
export function planBanner(sc: ServerClipsView | null): { line: string; upgrade: Upgrade } | null {
  if (!sc || (sc.state !== "plan" && sc.state !== "quota")) return null;
  const line = sc.line || (sc.state === "plan" ? PLAN_LINE : "There are not enough clip minutes left this month for this video. You can still export each moment from this tab.");
  return { line, upgrade: upgradeFor(sc) };
}

export interface ActionProblem { message: string; upgrade: Upgrade | null }
const CLIP_LIMIT = ["CLIP_PLAN", "CLIP_QUOTA"];
/** A refused render action as the screen says it next to the control: the server's own words, an upgrade only for the plan ones. */
export function actionProblem(e: { status?: number; code?: string; message?: string } | null | undefined, sc: ServerClipsView | null = null): ActionProblem | null {
  if (!e || typeof e.status !== "number") return null;
  const message = e.message?.trim() || "";
  if (e.status === 402 && e.code && CLIP_LIMIT.includes(e.code)) return { message: message || (e.code === "CLIP_PLAN" ? PLAN_LINE : "There are not enough clip minutes left this month."), upgrade: upgradeFor(sc) };
  if (e.status === 429 && e.code === "RENDER_CAP") return { message: message || "This video has reached its render limit.", upgrade: null };
  return null;
}
