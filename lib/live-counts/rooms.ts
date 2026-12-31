import "server-only";
import { buildBoard, diffBoard, viewerKey, type Viewer } from "./board";
import { onLiveRead } from "./keep";
import type { Board, BoardPatch } from "./types";

/**
 * R1629: one room per creator and access: however many tabs, phones and team members watch, a change is one read of the
 * database, sent to all of them. A room is built only after the sync stored something (or once a minute, for what
 * changes with time alone), and it is gone when the last page leaves.
 */
export type Listener = { board: (b: Board) => void; patch: (p: BoardPatch) => void };
type Room = { user: Viewer; people: Set<Listener>; board: Board | null; building: Promise<Board> | null; timer: ReturnType<typeof setTimeout> | null; builtAt: number; tick: ReturnType<typeof setInterval>; off: () => void };

const g = globalThis as unknown as { __liveRooms?: Map<string, Room> };
const rooms = (g.__liveRooms ??= new Map());

/** The rows of one sync run land close together: they go out as one message. */
export const GATHER_MS = 1_200;
export const APART_MS = 3_000;
export const REFRESH_MS = 60_000;
/** Open streams in this process, and for one creator: past these a page asks for the board every half minute instead. */
export const STREAMS_MAX = 400;
export const STREAMS_EACH = 12;

const count = () => [...rooms.values()].reduce((n, r) => n + r.people.size, 0);
export function hasPlace(user: Viewer): boolean {
  return count() < STREAMS_MAX && [...rooms.values()].reduce((n, r) => n + (r.user.id === user.id ? r.people.size : 0), 0) < STREAMS_EACH;
}
export const roomStats = () => ({ rooms: rooms.size, streams: count() });

function build(r: Room): Promise<Board> {
  r.building ??= buildBoard(r.user)
    .then((b) => {
      const was = r.board;
      r.board = b;
      r.builtAt = Date.now();
      const p = was ? diffBoard(was, b) : null;
      if (p) for (const x of [...r.people]) x.patch(p);
      return b;
    })
    .finally(() => (r.building = null));
  return r.building;
}

function schedule(r: Room) {
  if (r.timer) return;
  r.timer = setTimeout(() => {
    r.timer = null;
    // Something was stored while the last build was reading: look again right after it.
    const go = () => build(r).catch((e) => console.warn(JSON.stringify({ evt: "live.board_failed", error: (e as Error)?.message?.slice(0, 200) ?? "error" })));
    if (r.building) void r.building.then(go, go);
    else void go();
  }, Math.max(GATHER_MS, r.builtAt + APART_MS - Date.now()));
  r.timer.unref?.();
}

/** Join: the board comes at once unless the page already shows it (`rev`), then every change. Returns the way out. */
export async function join(user: Viewer, me: Listener, rev: string | null): Promise<() => void> {
  const key = viewerKey(user);
  let r = rooms.get(key);
  if (!r) {
    const room: Room = { user, people: new Set(), board: null, building: null, timer: null, builtAt: 0, tick: setInterval(() => schedule(room), REFRESH_MS), off: () => {} };
    room.tick.unref?.();
    room.off = onLiveRead(user.id, () => schedule(room));
    rooms.set(key, room);
    r = room;
  }
  const room = r;
  room.people.add(me);
  const leave = () => {
    room.people.delete(me);
    if (room.people.size || rooms.get(key) !== room) return;
    rooms.delete(key);
    clearInterval(room.tick);
    if (room.timer) clearTimeout(room.timer);
    room.off();
  };
  try {
    const b = room.board ?? (await build(room));
    if (b.rev !== rev) me.board(b);
  } catch (e) {
    leave();
    throw e;
  }
  return leave;
}
