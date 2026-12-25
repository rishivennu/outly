import type { ProjectDoc } from "./doc-core";

/**
 * R1563: undo and redo for the Editor, pure. A history is the document on screen, the ones before it and the ones
 * undone. Documents are never changed in place (timeline-core returns new ones), so a step is one reference, and a
 * long history costs little: unchanged tracks and clips are shared between steps.
 *
 * Steps that belong together become one: dragging a slider or nudging a clip commits many times a second with the
 * same `merge` name, and while they follow each other within MERGE_MS they replace the last step instead of adding
 * one. So one Undo takes back the whole drag, not a pixel of it.
 */

/** How many steps back are kept. The oldest fall off. */
export const HISTORY_MAX = 200;
/** Two commits with the same merge name closer than this are one step. */
export const MERGE_MS = 1000;

export type Step = { doc: ProjectDoc; /** What was done to leave this document, for "Undo trim". */ label: string };

export type History = {
  doc: ProjectDoc;
  /** Older documents, oldest first. `label` is the change that replaced each. */
  past: Step[];
  /** Undone documents, nearest first. `label` is the change that redo does again. */
  future: Step[];
  /** The merge name and time of the last commit, while the next one may still join it. */
  open: { merge: string; at: number } | null;
};

export const startHistory = (doc: ProjectDoc): History => ({ doc, past: [], future: [], open: null });

/**
 * A new document becomes the one on screen. The same document object changes nothing. With `merge`, a commit that
 * follows another of the same name within MERGE_MS joins it. Anything undone is dropped: a new change starts a new line.
 */
export function commit(h: History, doc: ProjectDoc, label: string, o: { merge?: string; at?: number } = {}): History {
  if (doc === h.doc) return h;
  const at = o.at ?? Date.now();
  const open = o.merge ? { merge: o.merge, at } : null;
  if (o.merge && h.open && h.open.merge === o.merge && at - h.open.at <= MERGE_MS && h.past.length) {
    return { doc, past: h.past, future: [], open };
  }
  const past = [...h.past, { doc: h.doc, label }];
  if (past.length > HISTORY_MAX) past.splice(0, past.length - HISTORY_MAX);
  return { doc, past, future: [], open };
}

/** Ends a run of merged commits (pointer up, field blur), so the next change is its own step. */
export const seal = (h: History): History => (h.open ? { ...h, open: null } : h);

export const canUndo = (h: History) => h.past.length > 0;
export const canRedo = (h: History) => h.future.length > 0;
export const undoLabel = (h: History) => h.past[h.past.length - 1]?.label ?? null;
export const redoLabel = (h: History) => h.future[0]?.label ?? null;

export function undo(h: History): History {
  const last = h.past[h.past.length - 1];
  if (!last) return h;
  return { doc: last.doc, past: h.past.slice(0, -1), future: [{ doc: h.doc, label: last.label }, ...h.future], open: null };
}

export function redo(h: History): History {
  const next = h.future[0];
  if (!next) return h;
  return { doc: next.doc, past: [...h.past, { doc: h.doc, label: next.label }], future: h.future.slice(1), open: null };
}

/**
 * R1580: back to a document that was on screen earlier, as if the steps since had never been made: a tool's Cancel.
 * Those steps are dropped, not kept for Redo, since cancelling is not undoing. When that document is no longer among
 * the steps (it fell off the oldest end, or it was undone past) it comes back as a step of its own, so Undo still
 * reaches what was there.
 */
export function rewind(h: History, doc: ProjectDoc, label = "Cancel"): History {
  if (doc === h.doc) return seal(h);
  for (let i = h.past.length - 1; i >= 0; i--) {
    if (h.past[i]!.doc === doc) return { doc, past: h.past.slice(0, i), future: [], open: null };
  }
  return commit(seal(h), doc, label);
}

/**
 * Swaps the document on screen without a step: for what is not the user's edit (another tab's copy was loaded, an
 * older project was moved onto the frame grid). With `clear` the steps go too, since they belong to the old document.
 */
export function replace(h: History, doc: ProjectDoc, o: { clear?: boolean } = {}): History {
  if (o.clear) return startHistory(doc);
  return { ...h, doc, open: null };
}
