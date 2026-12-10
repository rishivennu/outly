"use client";
import { useState } from "react";
import { Layers } from "lucide-react";
import { useUser } from "./UserContext";
import { api, ApiError } from "@/lib/client/api";
import { useToast } from "@/components/shared/Toast";
import { cn } from "@/lib/utils";

type Space = { key: string; name: string; accounts: number };

/**
 * R1373: the workspace bar. Shown on every studio page once the owner has made a workspace and the plan includes
 * switching (or while one is picked). Choosing a workspace narrows the whole studio to its accounts: Home, Content,
 * Calendar, Inbox, Analytics and the media library. A full reload follows, so nothing kept from the view before
 * (cached answers, warmed pages) is shown under the new one.
 */
export function WorkspaceSwitcher({ list, canSwitch }: { list: Space[]; canSwitch: boolean }) {
  const { ws, workspace } = useUser();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  if (!ws && (!canSwitch || list.length === 0)) return null;
  // The picked one is always an option, even if the list could not be read this time.
  const options = ws && !list.some((w) => w.key === ws.key) ? [{ key: ws.key, name: ws.name, accounts: -1 }, ...list] : list;
  const here = ws ? options.find((w) => w.key === ws.key) : null;

  const pick = async (key: string) => {
    if (busy || key === (ws?.key ?? "")) return;
    setBusy(true);
    try {
      await api("/api/workspaces/active", { method: "POST", json: { key: key || null } });
      window.location.reload();
    } catch (e) {
      setBusy(false);
      toast(e instanceof ApiError ? e.message : "The workspace didn't switch. Try again.", "error");
    }
  };

  return (
    <div data-workspace-bar className={cn("mtop-pre relative z-30 flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-border/60 px-[var(--frame-gutter)] py-2 text-sm backdrop-blur", ws ? "bg-[hsl(var(--lime)/0.14)]" : "bg-secondary/60")}>
      <label htmlFor="ws-pick" className="flex shrink-0 items-center gap-2 font-medium">
        <Layers className="h-4 w-4 text-lime-ink" aria-hidden="true" />
        Workspace
      </label>
      <select
        id="ws-pick"
        value={ws?.key ?? ""}
        disabled={busy}
        aria-describedby="ws-note"
        onChange={(e) => void pick(e.target.value)}
        className="h-9 touch:h-11 min-w-0 max-w-[min(18rem,60vw)] rounded-full bg-background px-3 text-[14px] font-medium hairline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-60"
      >
        <option value="">All workspaces</option>
        {options.map((w) => (
          <option key={w.key} value={w.key}>
            {w.name}
          </option>
        ))}
      </select>
      <p id="ws-note" role="status" className="min-w-0 text-[13px] text-muted-foreground">
        {busy
          ? "Switching..."
          : ws
            ? here && here.accounts === 0
              ? `${ws.name} has no accounts yet${workspace ? "." : ". Add them in Settings, Brand."}`
              : `Showing only ${ws.name}: its accounts, posts, inbox, numbers and files.`
            : "Showing everything. Pick a workspace to see one client or brand on its own."}
      </p>
    </div>
  );
}
