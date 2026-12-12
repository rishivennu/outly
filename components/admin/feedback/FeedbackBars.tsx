/** R1475: a labelled count list with a quiet bar per row. The numbers carry the meaning; the bar is decoration. */
export function FeedbackBars({ rows, label }: { rows: { key: string; label: string; count: number }[]; label: string }) {
  const max = Math.max(1, ...rows.map((r) => r.count));
  const total = rows.reduce((t, r) => t + r.count, 0);
  return (
    <ul aria-label={label} className="flex flex-col gap-2.5">
      {rows.map((r) => (
        <li key={r.key} className="grid grid-cols-[minmax(0,9rem)_1fr_auto] items-center gap-3 text-[13.5px]">
          <span className="truncate text-foreground" title={r.label}>{r.label}</span>
          <span aria-hidden="true" className="h-2 overflow-hidden rounded-full bg-foreground/[0.06]">
            <span className="block h-full rounded-full bg-lime" style={{ width: `${(r.count / max) * 100}%` }} />
          </span>
          <span className="tabular-nums text-muted-foreground">
            {r.count.toLocaleString("en-IN")}
            {total > 0 && <span className="ml-1 text-[12px]">({Math.round((r.count / total) * 100)}%)</span>}
          </span>
        </li>
      ))}
    </ul>
  );
}
