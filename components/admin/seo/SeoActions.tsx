"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/admin/Switch";
import { useToast } from "@/components/shared/Toast";
import { adminApi } from "@/lib/client/admin-api";

function useRun() {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<string>) => {
    setBusy(true);
    try {
      toast(await fn());
      router.refresh();
    } catch (e: any) {
      toast(e?.message || "That didn't work.", "error");
    } finally {
      setBusy(false);
    }
  };
  return { busy, run };
}

export function RunCheckButton() {
  const { busy, run } = useRun();
  return (
    <Button variant="lime" size="sm" disabled={busy} aria-busy={busy} onClick={() => run(async () => {
      const r = await adminApi<{ pages: number; problems: number; stopped: boolean }>("/api/admin/seo/check", { method: "POST", json: {} });
      return `Checked ${r.pages} pages, ${r.problems} problem${r.problems === 1 ? "" : "s"}${r.stopped ? ". Stopped early to stay under the time limit" : ""}.`;
    })}>{busy ? "Checking pages..." : "Run check"}</Button>
  );
}

export function IndexNowButton({ disabled }: { disabled?: boolean }) {
  const { busy, run } = useRun();
  return (
    <Button variant="outline" size="sm" disabled={busy || disabled} onClick={() => run(async () => {
      const r = await adminApi<{ sent: boolean; status?: number; count: number; reason?: string }>("/api/admin/seo/indexnow", { method: "POST", json: {} });
      if (r.reason) return r.reason;
      return r.sent ? `Sent ${r.count} URLs to IndexNow.` : `IndexNow did not accept the list${r.status ? ` (status ${r.status})` : ""}.`;
    })}>{busy ? "Sending..." : "Submit URLs to IndexNow"}</Button>
  );
}

/** R1375: Content Studio's SEO performance page refreshes its own report through `endpoint` (a content-area route). */
export function GscRefreshButton({ endpoint = "/api/admin/seo/gsc" }: { endpoint?: string } = {}) {
  const { busy, run } = useRun();
  return (
    <Button variant="outline" size="sm" disabled={busy} aria-busy={busy} onClick={() => run(async () => {
      const r = await adminApi<{ error: string | null }>(endpoint, { method: "POST", json: {} });
      return r.error ? r.error : "Search Console numbers refreshed.";
    })}>{busy ? "Refreshing..." : "Refresh"}</Button>
  );
}

export function CrawlerSwitch({ bot, blocked, locked }: { bot: string; blocked: boolean; locked?: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const [on, setOn] = useState(!blocked);
  const [busy, setBusy] = useState(false);
  const change = async (allow: boolean) => {
    setBusy(true);
    setOn(allow);
    try {
      await adminApi("/api/admin/seo/crawlers", { method: "PATCH", json: { bot, blocked: !allow } });
      toast(allow ? `${bot} allowed` : `${bot} blocked in robots.txt`);
      router.refresh();
    } catch (e: any) {
      setOn(!allow);
      toast(e?.message || "That didn't save.", "error");
    } finally {
      setBusy(false);
    }
  };
  return (
    <span className="inline-flex items-center gap-2">
      <Switch on={on} onChange={change} label={`Allow ${bot}`} disabled={busy} locked={locked} />
      <span className="text-[12.5px] text-muted-foreground">{locked ? "Always allowed" : on ? "Allowed" : "Blocked"}</span>
    </span>
  );
}
