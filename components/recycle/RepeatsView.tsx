"use client";
import { useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/shared/ConfirmDialog";
import { StatusBadge } from "@/components/shared/StatusBadge";
import { Thumb } from "@/components/shared/Thumb";
import { DocTile, TextTile } from "@/components/shared/TextTile";
import { PlatformOrb } from "@/components/shared/PlatformIcon";
import { useToast } from "@/components/shared/Toast";
import { fmt, useUser } from "@/components/shell/UserContext";
import { CARD } from "@/components/agent/bits";
import { ContentHeader } from "@/components/content/ContentTabs";
import { api, ApiError } from "@/lib/client/api";
import type { Platform } from "@/lib/domain";
import { ruleLine } from "@/lib/recycle/core";
import type { RepeatRow } from "@/lib/recycle/rules";
import { cn } from "@/lib/utils";

const words = (e: unknown) => (e instanceof ApiError ? e.message : "That didn't go through. Check your connection and try again.");

/** R1447: every repeat of the studio, with Pause, Resume and Stop. */
export function RepeatsView({ initial, canManage }: { initial: RepeatRow[]; canManage: boolean }) {
  const toast = useToast();
  const { timezone } = useUser();
  const [rows, setRows] = useState(initial);
  const [busy, setBusy] = useState<string | null>(null);
  const [stopping, setStopping] = useState<RepeatRow | null>(null);

  async function act(r: RepeatRow, method: "PATCH" | "DELETE", body: Record<string, unknown> | undefined, done: string) {
    setBusy(r.id);
    try {
      const res = await api<{ rules: RepeatRow[] }>(`/api/recycle/${r.id}`, { method, json: body });
      setRows(res.rules);
      toast(done, "ok");
      return true;
    } catch (e) {
      toast(words(e), "error");
      return false;
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="page-frame pb-20 pt-8 lg:pt-14">
      {/* R1497: a Content tab while its switch is on, so it opens on the same band and tabs as the others. */}
      <ContentHeader
        eyebrow="Content"
        title="Repeats"
        lede={
          <p className="mt-2 max-w-[62ch] text-[14px] text-muted-foreground">
            Posts that go out again on their own. Each repeat is a copy booked into your next free queue time, so you can edit or cancel it in the Calendar before it goes.
          </p>
        }
      />

      <section className={cn(CARD, "mt-5")} aria-labelledby="rp-list">
        <h2 id="rp-list" className="sr-only">Your repeats</h2>
        {rows.length === 0 ? (
          <p className="text-[14px] text-muted-foreground">
            Nothing repeats yet. On <Link href="/home#recycle" className="font-medium text-foreground underline underline-offset-4">Home</Link>, under Worth posting again, press Repeat on a post.
          </p>
        ) : (
          <ul className="flex flex-col divide-y divide-border/60">
            {rows.map((r) => {
              const open = r.status === "active" || r.status === "paused";
              return (
                <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 py-3 first:pt-0 last:pb-0 sm:flex-nowrap">
                  {r.words != null ? (
                    <TextTile text={r.words} className="h-16 w-12 shrink-0 rounded-xl" />
                  ) : r.thumb ? (
                    <Thumb src={r.thumb} alt="" className="h-16 w-12 shrink-0 rounded-xl" playOnHover={false} />
                  ) : (
                    <DocTile className="h-16 w-12 shrink-0 rounded-xl" />
                  )}
                  <span className="min-w-0 flex-1 basis-[calc(100%-60px)] sm:basis-auto">
                    <span className="flex min-w-0 items-center gap-2">
                      <span className="truncate font-medium">{r.title}</span>
                      <StatusBadge status={r.status} className="shrink-0" />
                    </span>
                    <span className="mt-0.5 flex flex-wrap items-center gap-x-2 text-sm text-muted-foreground">
                      <span className="flex -space-x-1.5" aria-hidden="true">{r.platforms.map((p) => <PlatformOrb key={p} platform={p as Platform} size={18} ring />)}</span>
                      <span>{ruleLine(r)}</span>
                      {r.status === "active" && r.nextAt && <span>· Next after {fmt(r.nextAt, timezone, { weekday: "short", month: "short", day: "numeric" })}</span>}
                    </span>
                    {r.status === "paused" && r.pausedReason && <span className="mt-1 block text-sm text-warning-ink">{r.pausedReason}</span>}
                    {r.lastPostId && (
                      <Link href={`/content?open=${r.lastPostId}`} className="mt-1 inline-flex min-h-9 items-center text-sm font-medium underline underline-offset-4">See the latest repeat</Link>
                    )}
                  </span>
                  {canManage && open && (
                    <span className="ml-[60px] flex gap-2 sm:ml-0">
                      {r.status === "active" ? (
                        <Button size="sm" variant="subtle" disabled={busy === r.id} onClick={() => act(r, "PATCH", { status: "paused" }, "Paused. Nothing new is booked until you resume.")}>Pause</Button>
                      ) : (
                        <Button size="sm" variant="subtle" disabled={busy === r.id} onClick={() => act(r, "PATCH", { status: "active" }, "Repeating again.")}>Resume</Button>
                      )}
                      <Button size="sm" variant="subtle" disabled={busy === r.id} onClick={() => setStopping(r)}>Stop</Button>
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <ConfirmDialog
        open={!!stopping}
        onOpenChange={(o) => !o && setStopping(null)}
        title="Stop repeating this post?"
        body="No more copies are made. Copies already booked stay in the Calendar; cancel them there if you don't want them."
        confirmLabel="Stop"
        busy={!!stopping && busy === stopping.id}
        onConfirm={async () => {
          if (!stopping) return;
          if (await act(stopping, "DELETE", undefined, "Stopped.")) setStopping(null);
        }}
      />
    </div>
  );
}
