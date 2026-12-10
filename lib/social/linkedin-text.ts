/**
 * R1425: the pure half of LinkedIn's words, client-safe so the composer counts what the publisher sends.
 * Commentary is "little text": these characters need a backslash or LinkedIn reads them as markup, and the
 * backslashes are part of what is sent, so a limit counts them too.
 */
export const escapeLittleText = (s: string) => s.replace(/[\\|{}@[\]()<>#*_~]/g, (c) => `\\${c}`);

export const littleTextLength = (s: string) => escapeLittleText(s).length;

/** Escaped, and never longer than `max`: a cut never leaves half an escape or half a surrogate pair. */
export function littleText(s: string, max: number) {
  const e = escapeLittleText(s);
  if (e.length <= max) return e;
  let cut = e.slice(0, max);
  if (/(?:^|[^\\])(?:\\\\)*\\$/.test(cut)) cut = cut.slice(0, -1);
  if (/[\uD800-\uDBFF]$/.test(cut)) cut = cut.slice(0, -1);
  return cut;
}
