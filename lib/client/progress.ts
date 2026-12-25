/**
 * R1578: a render loop reports its progress on every frame it draws (30 to 60 times a second), and each report is a
 * React state change on the screen that shows it, competing with the very frames being drawn. This passes a report on
 * at most every `ms` (four a second by default) and only when it moved by a whole percent. The first one and the
 * finished one (1) always go through.
 */
export function throttledProgress(fn: ((p: number) => void) | undefined, ms = 250, now: () => number = () => performance.now()): (p: number) => void {
  if (!fn) return () => {};
  let at = -Infinity;
  let sent = -1;
  return (p) => {
    const pct = Math.floor(p * 100);
    const t = now();
    if (p < 1 && (t - at < ms || pct === sent)) return;
    at = t;
    sent = pct;
    fn(p);
  };
}
