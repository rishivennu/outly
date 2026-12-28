"use client";
import type { ChangeEvent, ReactNode } from "react";
import { PencilLine } from "lucide-react";
import { StatusBadge } from "@/components/shared/StatusBadge";
import { PlatformOrb } from "@/components/shared/PlatformIcon";
import { fmt } from "@/components/shell/UserContext";
import { cardTitle, cardWhen, formatLabel } from "@/components/content/content-view";
import type { PostView } from "@/lib/services";
import { cn, compact as short } from "@/lib/utils";

const FOCUS = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[hsl(var(--ring))]";

/**
 * R1558: the Content List view. A real table from a tablet up (768px fits it, the title column takes what is left);
 * under 640px each row stacks into a small card: the picture beside its title, the rest under it.
 */
export function ContentTable({
  list,
  media,
  badge,
  tz,
  views,
  picking,
  selected,
  onToggle,
  onOpen,
  onQuickEdit,
  openLabel,
}: {
  list: PostView[];
  media: (p: PostView) => ReactNode;
  badge: (p: PostView) => string;
  tz: string;
  views: Record<string, number>;
  picking: boolean;
  selected: ReadonlySet<string>;
  onToggle: (index: number, shift: boolean) => void;
  onOpen: (p: PostView, index: number, shift: boolean) => void;
  onQuickEdit: (p: PostView) => void;
  openLabel: (p: PostView) => string;
}) {
  const th = "px-3 py-2 text-left text-xs font-medium uppercase tracking-wide text-muted-foreground";
  return (
    <div data-content-table className="mt-5 overflow-x-auto rounded-[22px] hairline max-sm:overflow-visible max-sm:rounded-none max-sm:border-0">
      <table className="w-full min-w-[700px] border-collapse text-sm max-sm:block max-sm:min-w-0">
        <caption className="sr-only">Your posts</caption>
        <thead className="max-sm:sr-only">
          <tr className="border-b border-border/60">
            {picking && (
              <th scope="col" className={cn(th, "w-12")}>
                <span className="sr-only">Selected</span>
              </th>
            )}
            <th scope="col" className={cn(th, "w-16")}>
              <span className="sr-only">Preview</span>
            </th>
            <th scope="col" className={th}>Title</th>
            <th scope="col" className={th}>Type</th>
            <th scope="col" className={th}>Status</th>
            <th scope="col" className={th}>Platforms</th>
            <th scope="col" className={th}>Date</th>
            <th scope="col" className={cn(th, "w-14")}>
              <span className="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody className="max-sm:grid max-sm:gap-2">
          {list.map((p, i) => {
            const title = cardTitle(p);
            const when = cardWhen(p);
            return (
              <tr key={p.id} data-row={p.id} className={cn("border-b border-border/40 align-middle last:border-0 max-sm:relative max-sm:grid max-sm:grid-cols-[56px_1fr_auto] max-sm:items-center max-sm:gap-x-3 max-sm:gap-y-1 max-sm:rounded-2xl max-sm:border-0 max-sm:bg-card/70 max-sm:p-2 max-sm:hairline", selected.has(p.id) && "bg-secondary/60")}>
                {picking && (
                  <td className="px-3 py-2 max-sm:absolute max-sm:left-1 max-sm:top-1 max-sm:z-10 max-sm:p-0">
                    <label className="grid h-11 w-11 cursor-pointer place-items-center rounded-full has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-[hsl(var(--ring))] max-sm:bg-black/55">
                      <input type="checkbox" checked={selected.has(p.id)} onChange={(e: ChangeEvent<HTMLInputElement>) => onToggle(i, !!(e.nativeEvent as MouseEvent).shiftKey)} aria-label={`Select ${title}`} className="h-5 w-5 cursor-pointer accent-[hsl(var(--lime))]" />
                    </label>
                  </td>
                )}
                <td className="px-3 py-2 max-sm:row-span-2 max-sm:p-0">
                  <div className="relative h-16 w-12 overflow-hidden rounded-xl bg-muted max-sm:h-[72px] max-sm:w-14">{media(p)}</div>
                </td>
                <td className="max-w-0 px-3 py-2 max-sm:max-w-none max-sm:p-0">
                  <button type="button" onClick={(e) => onOpen(p, i, e.shiftKey)} tabIndex={picking ? -1 : undefined} aria-label={`${title}, ${p.status}. ${openLabel(p)}`} className={cn("block w-full min-h-11 rounded-lg text-left", FOCUS)}>
                    <span title={title} className="line-clamp-2 font-medium text-foreground">
                      {title}
                    </span>
                    {p.batchName && <span className="block truncate text-xs text-muted-foreground">{p.splitGroup ? `${p.batchName} · own time per place` : p.batchName}</span>}
                  </button>
                </td>
                <td className="px-3 py-2 text-muted-foreground max-sm:hidden">{formatLabel(p.format)}</td>
                <td className="px-3 py-2 max-sm:col-start-2 max-sm:p-0">
                  <StatusBadge status={badge(p)} />
                </td>
                <td className="px-3 py-2 max-sm:hidden">
                  <span className="flex -space-x-1" aria-label={p.targets.length ? `On ${p.targets.map((t) => t.platform).join(", ")}` : "No platforms yet"}>
                    {p.targets.map((t) => (
                      <PlatformOrb key={t.id} platform={t.platform} size={22} ring />
                    ))}
                  </span>
                </td>
                <td className="whitespace-nowrap px-3 py-2 text-muted-foreground max-sm:col-span-2 max-sm:col-start-2 max-sm:p-0 max-sm:text-xs">
                  {when.label} <time dateTime={when.at}>{fmt(when.at, tz, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</time>
                  {p.status === "published" && views[p.id] ? <span className="block text-xs">{short(views[p.id])} views</span> : null}
                </td>
                <td className="px-3 py-2 max-sm:col-start-3 max-sm:row-start-1 max-sm:p-0">
                  {!picking && (
                    <button type="button" onClick={() => onQuickEdit(p)} aria-label={`Quick edit ${title}`} title="Quick edit" className={cn("grid h-11 w-11 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground motion-reduce:transition-none", FOCUS)}>
                      <PencilLine className="h-4 w-4" aria-hidden="true" />
                    </button>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
