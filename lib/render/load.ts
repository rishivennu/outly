import "server-only";
import { db } from "../db";
import { loadWindows, sumWeek, type RenderLoad } from "./load-core";

/** A week is read whole up to this many rows; past it the admin is told the numbers are a floor. */
export const LOAD_ROWS = 5000;

/**
 * R1585: the servers' rendering in the last 7 days and the 7 days before, from finished Editor exports and
 * Shorts Clipper's render records. Read-only. Null when the database couldn't be read, so the admin page still opens.
 */
export async function renderLoad(at = Date.now()): Promise<(RenderLoad & { capped: boolean }) | null> {
  const { from, mid, to } = loadWindows(at);
  const week = async (a: number, b: number) => {
    const range = { gte: new Date(a), lt: new Date(b) };
    const [exports, clips] = await Promise.all([
      db.editorRender.findMany({ where: { status: "done", finishedAt: range }, select: { startedAt: true, finishedAt: true }, take: LOAD_ROWS }),
      db.clipEvent.findMany({ where: { type: "render_rendered", at: range }, select: { data: true }, take: LOAD_ROWS }),
    ]);
    return { load: sumWeek(exports, clips), capped: exports.length >= LOAD_ROWS || clips.length >= LOAD_ROWS };
  };
  try {
    const [now, before] = await Promise.all([week(mid, to), week(from, mid)]);
    return { now: now.load, before: before.load, capped: now.capped || before.capped };
  } catch {
    return null;
  }
}
