/**
 * R1578: an Editor project (/editor/<id>) is a full-screen workspace of its own, not a page in the studio frame. One
 * pure rule, shared by the parts of the shell that step aside for it (Pip, the background preload) and by the tests.
 * The Editor's list of projects (/editor) is an ordinary studio page.
 */
export function isEditorWorkspace(path: string | null | undefined): boolean {
  if (!path) return false;
  const p = path.split(/[?#]/)[0].replace(/\/+$/, "");
  return /^\/editor\/[^/]+$/.test(p);
}
