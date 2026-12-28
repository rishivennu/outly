"use client";
import { LayoutGrid, List, Rows3, X } from "lucide-react";
import { PLATFORM_META, type Platform } from "@/lib/domain";
import { batchLabel, CONTENT_VIEWS, DENSITIES, DENSITY_LABEL, LIBRARY_SORTS, SORT_LABEL, VIEW_LABEL, type ContentView, type Density, type LibraryBatch, type LibrarySort } from "@/components/content/content-view";
import { cn } from "@/lib/utils";
import { useFitRow } from "@/lib/client/fit-row";

const FOCUS = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[hsl(var(--ring))]";
const SELECT = cn("h-11 min-w-0 max-w-[14rem] shrink-0 rounded-full max-sm:max-w-[11rem] bg-secondary/60 px-3.5 text-sm text-foreground hairline", FOCUS);
const VIEW_ICON = { gallery: LayoutGrid, list: List, compact: Rows3 } as const;

/**
 * R1558: the Content toolbar's second row: sort, platform, batch, view and density. Sorting and filtering happen on
 * the server (lib/posts/library.ts), so they hold for the whole library, not only the posts loaded so far.
 */
export function ContentToolbar({
  sort,
  onSort,
  platform,
  platforms,
  onPlatform,
  batch,
  batches,
  onBatch,
  view,
  onView,
  density,
  onDensity,
}: {
  sort: LibrarySort;
  onSort: (s: LibrarySort) => void;
  platform: Platform | null;
  platforms: readonly Platform[];
  onPlatform: (p: Platform | null) => void;
  batch: string | null;
  batches: readonly LibraryBatch[];
  onBatch: (b: string | null) => void;
  view: ContentView;
  onView: (v: ContentView) => void;
  density: Density;
  onDensity: (d: Density) => void;
}) {
  const chosen = batch ? batches.find((b) => b.id === batch) : null;
  // R1611: on a phone the tools are one line that swipes (FitRow), so they never stack four rows deep.
  const row = useFitRow<HTMLDivElement>(view, `${batches.length > 0 || !!batch}|${view}`, true, false);
  return (
    <div ref={row} data-content-toolbar className="edge-fade scrollbar-none -m-1 flex items-center gap-2 overflow-x-auto p-1 sm:m-0 sm:flex-wrap sm:overflow-visible sm:p-0">
      <label className="contents">
        <span className="sr-only">Sort</span>
        <select value={sort} onChange={(e) => onSort(e.target.value as LibrarySort)} className={SELECT}>
          {LIBRARY_SORTS.map((s) => (
            <option key={s} value={s}>
              {SORT_LABEL[s]}
            </option>
          ))}
        </select>
      </label>
      <label className="contents">
        <span className="sr-only">Platform</span>
        <select value={platform ?? ""} onChange={(e) => onPlatform((e.target.value || null) as Platform | null)} className={SELECT}>
          <option value="">All platforms</option>
          {platforms.map((p) => (
            <option key={p} value={p}>
              {PLATFORM_META[p].name}
            </option>
          ))}
        </select>
      </label>
      {(batches.length > 0 || batch) && (
        <label className="contents">
          <span className="sr-only">Batch</span>
          <select value={batch ?? ""} onChange={(e) => onBatch(e.target.value || null)} className={SELECT}>
            <option value="">All batches</option>
            {batch && !chosen && <option value={batch}>This batch</option>}
            {batches.map((b) => (
              <option key={b.id} value={b.id}>
                {batchLabel(b)} ({b.posts})
              </option>
            ))}
          </select>
        </label>
      )}
      <div className="flex shrink-0 items-center gap-2 sm:ml-auto sm:flex-wrap">
        <div role="group" aria-label="View" className="flex gap-0.5 rounded-full bg-secondary/60 p-0.5 hairline">
          {CONTENT_VIEWS.map((v) => {
            const Icon = VIEW_ICON[v];
            return (
              <button key={v} type="button" aria-pressed={view === v} onClick={() => onView(v)} className={cn("inline-flex min-h-11 items-center gap-1.5 rounded-full px-3 text-sm transition-colors motion-reduce:transition-none", FOCUS, view === v ? "bg-[#B5FF00] font-medium text-[#173A24]" : "text-muted-foreground hover:text-foreground")}>
                <Icon className="h-4 w-4" aria-hidden="true" />
                <span className="max-sm:sr-only">{VIEW_LABEL[v]}</span>
              </button>
            );
          })}
        </div>
        {view === "gallery" && (
          <label className="contents">
            <span className="sr-only">Density</span>
            <select value={density} onChange={(e) => onDensity(e.target.value as Density)} className={SELECT}>
              {DENSITIES.map((d) => (
                <option key={d} value={d}>
                  {DENSITY_LABEL[d]}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
    </div>
  );
}

/** R1558: the filters in use, each with its own remove button. */
export function FilterPills({ pills, onClear }: { pills: { key: string; label: string; remove: () => void }[]; onClear: () => void }) {
  if (!pills.length) return null;
  return (
    <ul aria-label="Filters in use" className="mt-2 flex flex-wrap items-center gap-2">
      {pills.map((p) => (
        <li key={p.key}>
          <button type="button" onClick={p.remove} aria-label={`Remove filter: ${p.label}`} className={cn("inline-flex min-h-11 items-center gap-1.5 rounded-full bg-secondary px-3 text-[13px] font-medium text-foreground hairline hover:bg-secondary/70", FOCUS)}>
            {p.label} <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </li>
      ))}
      {pills.length > 1 && (
        <li>
          <button type="button" onClick={onClear} className={cn("min-h-11 rounded-full px-3 text-[13px] text-muted-foreground underline underline-offset-4 hover:text-foreground", FOCUS)}>
            Clear all
          </button>
        </li>
      )}
    </ul>
  );
}
