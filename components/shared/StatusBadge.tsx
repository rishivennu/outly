import { cn } from "@/lib/utils";

/**
 * The real technical state, always spelled out. Friendly copy lives next to a
 * badge, never instead of it, so "You're live." never hides "failed".
 */
const MAP: Record<string, { label: string; dot: string; text: string }> = {
  draft: { label: "Draft", dot: "bg-muted-foreground", text: "text-muted-foreground" },
  queued: { label: "Queued", dot: "bg-cyan", text: "text-foreground" },
  pending: { label: "Queued", dot: "bg-cyan", text: "text-foreground" },
  uploading: { label: "Uploading", dot: "bg-cyan animate-pulse", text: "text-foreground" },
  processing: { label: "Processing", dot: "bg-accent animate-pulse", text: "text-foreground" },
  publishing: { label: "Publishing", dot: "bg-accent animate-pulse", text: "text-foreground" },
  scheduled: { label: "Scheduled", dot: "bg-accent", text: "text-foreground" },
  published: { label: "Published", dot: "bg-success", text: "text-success-ink" },
  partial: { label: "Partly published", dot: "bg-warning", text: "text-warning-ink" },
  failed: { label: "Failed", dot: "bg-destructive", text: "text-destructive" },
  attention: { label: "Requires attention", dot: "bg-warning", text: "text-warning-ink" },
  needs_reconnect: { label: "Needs reconnection", dot: "bg-warning", text: "text-warning-ink" },
  disconnected: { label: "Disconnected", dot: "bg-muted-foreground", text: "text-muted-foreground" },
  connected: { label: "Connected", dot: "bg-success", text: "text-success-ink" },
  // R1219: lifecycle (lib/posts/lifecycle), apart from the publishing status.
  archived: { label: "Archived", dot: "bg-muted-foreground", text: "text-muted-foreground" },
  deleted: { label: "Deleted", dot: "bg-muted-foreground", text: "text-muted-foreground" },
  needs_verification: { label: "Needs verification", dot: "bg-warning", text: "text-warning-ink" },
  unavailable: { label: "Can't check", dot: "bg-muted-foreground", text: "text-muted-foreground" },
  // R1447: a repeat (automatic reposting).
  active: { label: "Active", dot: "bg-success", text: "text-success-ink" },
  paused: { label: "Paused", dot: "bg-warning", text: "text-warning-ink" },
  done: { label: "Done", dot: "bg-muted-foreground", text: "text-muted-foreground" },
  stopped: { label: "Stopped", dot: "bg-muted-foreground", text: "text-muted-foreground" },
};

/** Status is always dot + word, never colour alone. R1499: `label` says the same state more exactly ("Not scheduled" for a draft with a time). */
export function StatusBadge({ status, label, className }: { status: string; label?: string; className?: string }) {
  const s = MAP[status] ?? { label: status, dot: "bg-muted-foreground", text: "text-muted-foreground" };
  return (
    <span className={cn("glass-strong inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium", s.text, className)}>
      <span className={cn("h-1.5 w-1.5 shrink-0 rounded-full", s.dot)} aria-hidden="true" />
      {label ?? s.label}
    </span>
  );
}
