/**
 * R1568: what a chat message asks the Editor for, as structure. Pure, rules only: no model reads these, so a
 * project, a file or an export is never named by an id from someone's words. The task layer
 * (lib/agent/editor-task.ts) finds the project by its name, the newest video in the library, and the export this
 * chat started, and runs the Editor's tools (lib/agent/tools/editor.ts) with what it found.
 */

export const EDITOR_ACTIONS = ["new_project", "captions", "cuts", "reframe", "export", "status", "post"] as const;
export type EditorAction = (typeof EDITOR_ACTIONS)[number];

export type EditorAsk = {
  action: EditorAction;
  /** The project's name as typed. Null = "the project": the one this chat last worked on. */
  project: string | null;
  /** new_project: the file's name as typed. Null = the newest video in the library. */
  file: string | null;
  /** export: the height asked for (1080 for "1080p"). Null = the Editor's own default. */
  p: number | null;
};

/** The Editor tool each request ends in. */
export const EDITOR_TOOL: Record<EditorAction, string> = {
  new_project: "create_editing_project",
  captions: "generate_video_captions",
  cuts: "apply_smart_cuts",
  reframe: "reframe_video",
  export: "render_video",
  status: "get_render_status",
  post: "create_post_from_export",
};

export const isEditorIntent = (intent: string | null | undefined): boolean => !!intent && intent.startsWith("editor_");
export const editorIntent = (a: EditorAction) => `editor_${a}`;

const QUOTED = /"([^"]{1,120})"|“([^”]{1,120})”|‘([^’]{1,120})’|(?<![\p{L}\p{N}])'([^']{2,120})'(?![\p{L}\p{N}])/u;
const quoted = (raw: string): string | null => {
  const m = raw.match(QUOTED);
  return (m?.[1] ?? m?.[2] ?? m?.[3] ?? m?.[4] ?? "").trim() || null;
};
const tidy = (s: string) => s.trim().replace(/^["“'‘`]+|["”'’`.!?,]+$/g, "").trim();
/** Words that point at a project without naming it. */
const POINTER = /^(?:it|this|that|this one|that one|the|my|our|mine|the same|same|current|the current|latest|the latest|last|the last|new|the new)?$/i;

/** A typed answer to "which project?" or "which video?": the name, without the words around it. */
export function nameAnswer(text: string): string | null {
  const q = quoted(text);
  if (q) return q;
  const bare = tidy(text);
  const named = bare.replace(/^(?:the |my |our )?(?:project|video|file|clip)(?: (?:called|named))?\s+/i, "");
  // "the Launch teaser project": the words around the name go; a name that starts with "The" on its own is kept.
  const s = tidy(/\s+(?:project|video|file|clip)$/i.test(named) ? named.replace(/\s+(?:project|video|file|clip)$/i, "").replace(/^(?:the|my|our)\s+/i, "") : named);
  return s && s.length <= 120 && !POINTER.test(s) ? s : null;
}

/* ---------- R1569: which clip, when a project has more than one that could be cut or reframed ---------- */

export type ClipOption = { id: string; name: string };
const at = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

/**
 * The clips a "which clip?" question offers, in timeline order, each under a name that tells it apart: the clip's
 * own name, with where it starts when two clips share a name, and a number when even that is the same.
 */
export function clipOptions(lines: { id: string; label?: string | null; startMs?: number | null }[]): ClipOption[] {
  const rows = lines.map((l) => ({ id: l.id, base: (l.label ?? "").trim().replace(/\s+/g, " ") || "Clip", startMs: l.startMs ?? 0 })).sort((a, b) => a.startMs - b.startMs);
  const count = (xs: string[]) => xs.reduce((m, x) => m.set(x.toLowerCase(), (m.get(x.toLowerCase()) ?? 0) + 1), new Map<string, number>());
  const bases = count(rows.map((r) => r.base));
  const timed = rows.map((r) => (bases.get(r.base.toLowerCase())! > 1 ? `${r.base} (at ${at(r.startMs)})` : r.base));
  const names = count(timed);
  const seen = new Map<string, number>();
  return rows.map((r, i) => {
    const key = timed[i]!.toLowerCase();
    const n = (seen.get(key) ?? 0) + 1;
    seen.set(key, n);
    return { id: r.id, name: names.get(key)! > 1 ? `${timed[i]} #${n}` : timed[i]! };
  });
}

const ORDINAL: Record<string, number> = { first: 0, "1st": 0, second: 1, "2nd": 1, third: 2, "3rd": 2, fourth: 3, "4th": 3 };

/** The clip a typed answer means, when its whole name was typed (or tapped). Case and quotes around it do not matter. */
export function clipExact(text: string, options: ClipOption[]): ClipOption | null {
  const said = tidy(text.replace(/\s+/g, " ")).toLowerCase();
  if (!said) return null;
  return options.find((o) => o.name.toLowerCase() === said || tidy(o.name).toLowerCase() === said) ?? null;
}

/**
 * The clip a typed answer means: its name, the only one whose name has those words in it, or its place in the list
 * ("the second one", "clip 2", "the last one"). Null when the words fit no clip or more than one.
 */
export function clipAnswer(text: string, options: ClipOption[]): ClipOption | null {
  const exact = clipExact(text, options);
  if (exact) return exact;
  const said = tidy(text.replace(/\s+/g, " ")).toLowerCase();
  const place = said.match(/^(?:the )?(first|second|third|fourth|1st|2nd|3rd|4th|last)(?: (?:one|clip))?$/) ?? said.match(/^(?:clip |number |no\.? ?|#)?(\d{1,2})$/);
  if (place) {
    const i = place[1] === "last" ? options.length - 1 : /^\d+$/.test(place[1]!) ? Number(place[1]) - 1 : ORDINAL[place[1]!]!;
    return options[i] ?? null;
  }
  const name = (nameAnswer(text) ?? "").toLowerCase();
  if (name.length < 3) return null;
  const hits = options.filter((o) => o.name.toLowerCase().includes(name));
  return hits.length === 1 ? hits[0]! : null;
}

/** The project a message names: quoted, "project Launch teaser", or "the Launch teaser project". */
export function projectNameIn(raw: string): string | null {
  const q = quoted(raw);
  if (q) return q;
  const after = raw.match(/\bproject(?: (?:called|named))?\s+(.+?)(?=\s+(?:in|at|as|to|for|with|and|then|please)\b|[.,!?]|$)/i);
  if (after) {
    const n = tidy(after[1]!);
    if (n && !POINTER.test(n) && !/^(?:from|using|out of|in|at|as|to|for|with)\b/i.test(n)) return n;
  }
  // Only the words between the nearest "the", "my" or "our" and "project": in "cut the quiet parts out of the project" there are none.
  const before = raw.match(/\b(?:the|my|our)\s+((?:(?!\b(?:the|my|our)\b)[^.,!?])+?)\s+project\b/i);
  if (before) {
    const n = tidy(before[1]!);
    if (n && !POINTER.test(n) && !/^(?:editing|editor|video|new|latest|last|current|same)$/i.test(n) && n.split(" ").length <= 8) return n;
  }
  return null;
}

/** "1080p", "720p", "4K", "full HD". */
export function heightIn(s: string): number | null {
  if (/\b4k\b|\buhd\b|\b2160p?\b/.test(s)) return 2160;
  if (/\b2k\b|\b1440p?\b/.test(s)) return 1440;
  if (/\bfull hd\b|\b1080p?\b/.test(s)) return 1080;
  if (/\b720p?\b|\bhd\b/.test(s)) return 720;
  if (/\b480p?\b/.test(s)) return 480;
  return null;
}

const LATEST_FILE = /\b(?:my|the|our) (?:latest|newest|last|most recent|recent) (?:uploaded )?(?:video|upload|clip|file|recording|footage)\b/;
const PROJECT = /\bprojects?\b/;
const EXPORT = "(?:export|exported video|exported file|render|rendered video)";

/** Reads one message. Null when it is not a request for the Editor. */
export function parseEditorTurn(text: string): EditorAsk | null {
  const raw = text.trim().replace(/\s+/g, " ");
  if (!raw || raw.length > 600) return null;
  const s = raw.toLowerCase();
  const ask = (action: EditorAction, more: Partial<EditorAsk> = {}): EditorAsk => ({ action, project: null, file: null, p: null, ...more });

  // How an export is going.
  if (new RegExp(`\\bhow(?:'s| is| are)? (?:the|my|that) ${EXPORT} (?:going|doing|coming along)\\b|\\b(?:is|has) (?:the|my|that) ${EXPORT} (?:done|ready|finished|complete)\\b|\\b${EXPORT} (?:status|progress)\\b|\\b(?:status|progress) of (?:the|my|that) ${EXPORT}\\b`).test(s)) return ask("status");

  // The finished export as a draft post. "Post the export" makes a draft: sending is always the creator's own step.
  if (new RegExp(`^(?:please |can you |could you |now |then )*(?:post|share|publish|schedule|upload) (?:the|my|that|this) ${EXPORT}\\b`).test(s) || new RegExp(`\\b(?:make|create|turn|save|prepare|draft)\\b.*\\b(?:posts?|drafts?)\\b.*\\b(?:from|with|of|out of|using) (?:the|my|that|this) ${EXPORT}\\b`).test(s) || new RegExp(`\\b(?:turn|make|save) (?:the|my|that|this) ${EXPORT} (?:into|as) (?:a )?(?:post|draft)\\b`).test(s)) return ask("post");

  // A new project from a file in the library.
  const fromFile = raw.match(/\b(?:make|create|start|begin|set up|open|build)\b.*\bproject\b.*?\b(?:from|with|using|out of)\s+(.+)$/i);
  if (fromFile) {
    const rest = fromFile[1]!;
    if (LATEST_FILE.test(rest.toLowerCase())) return ask("new_project");
    const named = quoted(rest) ?? tidy(rest.replace(/^(?:my |the |our )?(?:video|file|clip|upload|recording)(?: (?:called|named))?\s+/i, "").replace(/^(?:my|the|our)\s+/i, "").replace(/\s+(?:video|file|clip|upload|recording)$/i, ""));
    return ask("new_project", { file: named && !POINTER.test(named) ? named.slice(0, 120) : null });
  }
  if (/^(?:please |can you |could you )?(?:edit|open) /.test(s) && LATEST_FILE.test(s) && /\b(?:editor|edit)\b/.test(s)) return ask("new_project");

  const names = PROJECT.test(s) || /\bin the editor\b/.test(s);
  if (!names) return null;
  // Work on posts is never the Editor's, whatever a post, a batch or a campaign is called ("my project launch posts").
  if (/\b(?:posts?|drafts?|scheduled|batch|campaign|calendar|hashtags?)\b/.test(s)) return null;
  const project = projectNameIn(raw);

  if (/\b(?:add|generate|make|create|write|put|get)\b.*\b(?:captions?|subtitles?)\b/.test(s) || /^(?:please |can you |could you )?(?:caption|subtitle)\b/.test(s)) return ask("captions", { project });
  if (/\b(?:remove|cut|trim|delete|take out|strip|drop)\b.*\b(?:silences?|silent (?:parts?|bits?|gaps?)|quiet (?:parts?|bits?|gaps?)|pauses|dead air)\b|\bsmart cuts?\b/.test(s)) return ask("cuts", { project });
  if (/\b(?:re-?frame|auto-?frame|smart crop|keep (?:me|the speaker|faces?) in (?:the )?frame)\b/.test(s)) return ask("reframe", { project });
  if (/^(?:please |can you |could you |now |then )*(?:export|render)\b/.test(s)) return ask("export", { project, p: heightIn(s) });
  return null;
}
