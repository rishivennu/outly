/**
 * R1373: the media library (/content/library). Every file a studio has uploaded, to find again and reuse without a
 * second upload. Pure rules, so they are unit-tested without a database.
 *
 * Who sees what:
 *  - the owner sees every file, on every plan;
 *  - team members use the library when the owner's plan has the "Shared media library" perk;
 *  - inside a workspace the list is that workspace's files plus the ones shared with every workspace;
 *  - a member limited to some accounts sees the shared files, the files of the workspaces that hold one of their
 *    accounts, and anything they uploaded themselves.
 * This decides what the library lists. The lock on one file opened by its id is lib/media/reach.ts: the same rule
 * without the "workspace I am in" part, which is a view and not a permission.
 */
export const MEDIA_PAGE = 48;
export const MEDIA_Q_MAX = 100;
export const MEDIA_KINDS = ["all", "video", "image", "document"] as const;
export type MediaKind = (typeof MEDIA_KINDS)[number];
export const isMediaKind = (v: unknown): v is MediaKind => typeof v === "string" && (MEDIA_KINDS as readonly string[]).includes(v);

export interface LibraryFile {
  id: string;
  name: string;
  /** R1445: "document" is a PDF for a LinkedIn document post. */
  kind: "video" | "image" | "document";
  bytes: number;
  duration: number | null;
  width: number | null;
  height: number | null;
  /** Pages in a PDF; null for a photo or a video. */
  pages: number | null;
  createdAt: string;
  thumbnailUrl: string | null;
  /** The uploader's name. Null when it is not known (a file from before R1373) or the plan has no shared library. */
  uploader: string | null;
  /** Uploaded by the person looking. */
  mine: boolean;
  /** The workspace it is filed under; null = shared with every workspace. */
  workspace: string | null;
  /** Posts and drafts that use it. A file in use can't be moved to Trash. */
  uses: number;
  /** R1558: which of those posts this person may open (newest first, at most USED_BY_MAX), to say what holds the file. */
  usedBy: { id: string; title: string; status: string }[];
}

export const USED_BY_MAX = 5;
/** R1558: where a post that uses a file opens: the Content page with that post's sheet up. */
export const postHref = (id: string) => `/content?open=${encodeURIComponent(id)}`;
/** "Used by these posts", and how many more there are than the ones named. */
export const usedByMore = (f: Pick<LibraryFile, "uses" | "usedBy">) => Math.max(0, f.uses - f.usedBy.length);

export interface LibraryView {
  files: LibraryFile[];
  nextCursor: string | null;
  /** The workspaces this person can file a file under, by name. */
  workspaces: { key: string; name: string }[];
  /** The workspace the studio is switched into, if any. */
  active: { key: string; name: string } | null;
  /** The plan has "Shared media library": uploader names, the "mine" filter and moving files between workspaces. */
  shared: boolean;
  planName: string;
}

/**
 * The database filter for the files one person's library lists.
 * `active` = the workspace they are in; `visible` = the workspace keys they can see (null = all of them: the owner
 * or a member with every account); `me` = the person signed in.
 */
export function libraryScope(o: { active: string | null; visible: readonly string[] | null; me: string }): Record<string, unknown> {
  if (o.active) return { OR: [{ workspaceKey: o.active }, { workspaceKey: null }] };
  if (o.visible === null) return {};
  return { OR: [{ workspaceKey: null }, ...(o.visible.length ? [{ workspaceKey: { in: [...o.visible] } }] : []), { uploadedById: o.me }] };
}

/** May this person see a file filed under `fileKey`? The same rule as libraryScope, for one row already loaded. */
export function fileVisible(file: { workspaceKey: string | null; uploadedById: string | null }, o: { active: string | null; visible: readonly string[] | null; me: string }): boolean {
  if (o.active) return file.workspaceKey === null || file.workspaceKey === o.active;
  if (o.visible === null) return true;
  return file.workspaceKey === null || o.visible.includes(file.workspaceKey) || file.uploadedById === o.me;
}

const KB = 1024;
/** "3.2 MB". Whole numbers under 10 KB; one decimal above. */
export function fileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 KB";
  if (bytes < KB * KB) return `${Math.max(1, Math.round(bytes / KB))} KB`;
  if (bytes < KB * KB * KB) return `${(bytes / (KB * KB)).toFixed(1)} MB`;
  return `${(bytes / (KB * KB * KB)).toFixed(2)} GB`;
}

/** "0:42", "12:05", "1:02:09". Empty for a photo or an unknown length. */
export function fileLength(seconds: number | null | undefined): string {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds <= 0) return "";
  const s = Math.round(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

/** Where "Use in a post" goes: a video opens the video composer, a photo the photo composer, a PDF the document one. */
export const useInPostHref = (f: { id: string; kind: LibraryFile["kind"] }) => {
  const id = encodeURIComponent(f.id);
  if (f.kind === "image") return `/create?format=photo&media=${id}`;
  if (f.kind === "document") return `/create?format=document&media=${id}`;
  return `/create?media=${id}`;
};

/** "1 page" / "12 pages". Empty when it isn't known. */
export const pagesLine = (n: number | null | undefined) => (typeof n === "number" && n > 0 ? `${n} ${n === 1 ? "page" : "pages"}` : "");

/** The line under a file's name: "Video · 0:42 · 12.4 MB", "Document · 12 pages · 2.1 MB". */
export function fileLine(f: Pick<LibraryFile, "kind" | "bytes" | "duration"> & { pages?: number | null }): string {
  if (f.kind === "document") return ["Document", pagesLine(f.pages), fileSize(f.bytes)].filter(Boolean).join(" \u00b7 ");
  return [f.kind === "image" ? "Photo" : "Video", fileLength(f.duration), fileSize(f.bytes)].filter(Boolean).join(" \u00b7 ");
}

/** "Used in 1 post" / "Used in 3 posts" / "Not used yet". */
export const usesLine = (n: number) => (n <= 0 ? "Not used yet" : `Used in ${n} ${n === 1 ? "post" : "posts"}`);
