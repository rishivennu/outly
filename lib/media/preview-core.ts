// R1387: pure rules for preview links (no server imports, so tests and the browser helper can share them).

export type PreviewPart = "file" | "thumb";
export type Previewable = { id: string; storageKey: string; thumbnailKey: string | null; mimeType: string };

/**
 * The stored object a preview shows. "/..." is a public sample poster (returned as is); "sample/" files have no
 * object behind them. A photo is its own thumbnail (1131).
 */
export function previewKey(m: Previewable, part: PreviewPart): string | null {
  const key = part === "thumb" ? (m.thumbnailKey ?? (m.mimeType.startsWith("image/") ? m.storageKey : null)) : m.storageKey;
  if (!key || key.startsWith("sample/")) return null;
  return key;
}

export const isPublicPath = (key: string) => key.startsWith("/");

/** A short fingerprint of the key: the path changes when the file does, and carries nothing of the key itself. */
export function keyTag(key: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(36).padStart(7, "0");
}

/** The gateway path for a file: stable, no token, no storage key. `base` is where the gateway lives. */
export function previewPath(base: string, part: PreviewPart, key: string): string {
  return `${base}?${part === "thumb" ? "part=thumb&" : ""}v=${keyTag(key)}`;
}

export const mediaPreviewBase = (id: string) => `/api/media/${encodeURIComponent(id)}/preview`;
export const coverPreviewBase = (postId: string) => `/api/posts/${encodeURIComponent(postId)}/cover`;
export const reviewPreviewBase = (token: string) => `/api/review/${encodeURIComponent(token)}/media`;

export const partOf = (v: string | null): PreviewPart => (v === "thumb" ? "thumb" : "file");
