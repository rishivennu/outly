"use client";
import { useEffect, useState } from "react";
import { Archive, ArchiveRestore, Pencil, Plus, Search, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/shared/ConfirmDialog";
import { PopMenu } from "@/components/shared/PopMenu";
import { useToast } from "@/components/shared/Toast";
import { RUN_LABEL } from "@/lib/agent/state-core";
import type { ConversationListItem, RunListItem } from "@/lib/agent/views";
import { cn } from "@/lib/utils";
import { agentApi, errText, SMALL_BTN, StatusText, When } from "./bits";
import { groupConversations, RUN_TONE, unwrap } from "./agent-core";

const ROW = "flex min-h-11 w-full items-center gap-2 rounded-2xl px-2.5 text-left text-sm transition-colors duration-menu focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring";
const convUrl = (id: string) => `/api/agent/conversations/${encodeURIComponent(id)}`;

/**
 * R1554: past chats and tasks. Search, New chat, chats in date groups with their newest task's status, open to
 * resume, rename, archive (and bring back) or delete with a confirm. Recent tasks lists every run, chat or not
 * (a task started from the API has no chat), status only: a task's errors show when it is opened.
 */
export function HistoryPanel({ conversations, runs, activeId, runId, now, onOpen, onNew, onOpenRun, onChanged }: { conversations: ConversationListItem[]; runs: RunListItem[]; activeId: string | null; runId: string | null; now: number; onOpen: (id: string) => void; onNew: () => void; onOpenRun: (id: string) => void; onChanged: (removedId?: string, updated?: ConversationListItem) => void }) {
  const toast = useToast();
  const [q, setQ] = useState("");
  const [archived, setArchived] = useState<ConversationListItem[] | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    if (!showArchived) return;
    let off = false;
    agentApi<unknown>("/api/agent/conversations?archived=1")
      .then((r) => !off && (setArchived(unwrap<ConversationListItem[]>(r, "conversations") ?? []), setProblem(null)))
      .catch((e) => !off && setProblem(errText(e)));
    return () => {
      off = true;
    };
  }, [showArchived, conversations]);

  const list = showArchived ? archived ?? [] : conversations;
  const groups = groupConversations(list, now, q);

  // Archiving the open chat closes it; renaming it or bringing it back keeps it open with its new state.
  const changed = (c: ConversationListItem, how: "renamed" | "archived" | "restored" | "deleted", updated?: ConversationListItem) => {
    onChanged(how === "archived" || how === "deleted" ? c.id : undefined, updated);
    if (showArchived && how !== "renamed") setArchived((xs) => (xs ? xs.filter((x) => x.id !== c.id) : xs));
  };

  return (
    <div className="flex min-h-0 flex-col gap-3">
      <div className="flex items-center gap-2">
        <Button variant="lime" size="sm" className="flex-1" onClick={onNew}>
          <Plus className="h-4 w-4" aria-hidden /> New chat
        </Button>
      </div>
      <label className="flex min-h-11 items-center gap-2 rounded-full bg-secondary/50 px-3 hairline focus-within:outline focus-within:outline-2 focus-within:outline-ring">
        <Search className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
        <span className="sr-only">Search chats</span>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search chats" className="min-w-0 flex-1 bg-transparent text-sm outline-none" />
      </label>

      <nav aria-label={showArchived ? "Archived chats" : "Chats"}>
        {problem && <p className="text-[13px] text-destructive">{problem}</p>}
        {showArchived && !archived && !problem && <p className="px-1 text-[13px] text-muted-foreground">Loading archived chats…</p>}
        {groups.length === 0 && (!showArchived || archived) && (
          <p className="px-1 text-[13px] text-muted-foreground">{q.trim() ? "No chat matches that." : showArchived ? "No archived chats." : "No chats yet. What you ask the agent is kept here."}</p>
        )}
        {groups.map((g) => (
          <section key={g.group} className="mb-3 last:mb-0" aria-label={g.group}>
            <h3 className="px-2.5 pb-1 text-[12px] font-semibold text-muted-foreground">{g.group}</h3>
            <ul className="grid grid-cols-1 gap-0.5">
              {g.items.map((c) => (
                <ChatRow key={c.id} c={c} active={c.id === activeId} onOpen={() => onOpen(c.id)} onChanged={changed} toast={toast} />
              ))}
            </ul>
          </section>
        ))}
        <button type="button" className={cn(SMALL_BTN, "mt-1")} aria-pressed={showArchived} onClick={() => setShowArchived((s) => !s)}>
          <Archive className="h-4 w-4" aria-hidden /> {showArchived ? "Back to chats" : "Archived"}
        </button>
      </nav>

      {runs.length > 0 && (
        <section aria-labelledby="agent-recent" className="border-t border-border/60 pt-3">
          <h2 id="agent-recent" className="px-2.5 pb-1 text-[12px] font-semibold text-muted-foreground">Recent tasks</h2>
          <RecentRuns runs={runs} runId={runId} onOpenRun={onOpenRun} />
        </section>
      )}
    </div>
  );
}

function RecentRuns({ runs, runId, onOpenRun }: { runs: RunListItem[]; runId: string | null; onOpenRun: (id: string) => void }) {
  return (
    <ul className="grid grid-cols-1 gap-0.5">
      {runs.map((r) => {
        const shown = r.id === runId;
        return (
          <li key={r.id}>
            <button
              type="button"
              aria-current={shown ? "true" : undefined}
              className={cn(
                "flex min-h-11 w-full items-center gap-2 rounded-2xl px-2.5 text-left text-sm focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
                shown ? "bg-secondary/60 font-medium" : "[@media(hover:hover)]:hover:bg-secondary/50",
              )}
              onClick={() => !shown && onOpenRun(r.id)}
            >
              <span className="min-w-0 flex-1 truncate">{r.instruction}</span>
              <StatusText tone={RUN_TONE[r.status]} label={RUN_LABEL[r.status]} className="shrink-0 whitespace-nowrap text-[12px] text-muted-foreground" />
            </button>
          </li>
        );
      })}
    </ul>
  );
}

type Change = (c: ConversationListItem, how: "renamed" | "archived" | "restored" | "deleted", updated?: ConversationListItem) => void;

function ChatRow({ c, active, onOpen, onChanged, toast }: { c: ConversationListItem; active: boolean; onOpen: () => void; onChanged: Change; toast: ReturnType<typeof useToast> }) {
  const [renaming, setRenaming] = useState(false);
  const [title, setTitle] = useState(c.title);
  const [busy, setBusy] = useState(false);
  const [askDelete, setAskDelete] = useState(false);

  const patch = async (body: { title?: string; archived?: boolean }, done: string) => {
    setBusy(true);
    try {
      const r = await agentApi<unknown>(convUrl(c.id), { method: "PATCH", json: body });
      toast(done, "ok");
      setRenaming(false);
      onChanged(c, body.archived === undefined ? "renamed" : body.archived ? "archived" : "restored", unwrap<ConversationListItem>(r, "conversation") ?? undefined);
    } catch (e) {
      toast(errText(e), "error");
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    setBusy(true);
    try {
      await agentApi(convUrl(c.id), { method: "DELETE" });
      toast("Chat deleted. Its finished tasks stay in Recent tasks.", "ok");
      setAskDelete(false);
      onChanged(c, "deleted");
    } catch (e) {
      toast(errText(e), "error");
    } finally {
      setBusy(false);
    }
  };

  if (renaming) {
    return (
      <li>
        <form
          className="flex items-center gap-1 rounded-2xl bg-secondary/60 p-1"
          onSubmit={(e) => {
            e.preventDefault();
            if (title.trim() && title.trim() !== c.title) void patch({ title: title.trim() }, "Chat renamed.");
            else setRenaming(false);
          }}
        >
          <label className="sr-only" htmlFor={`rename-${c.id}`}>Chat name</label>
          <input id={`rename-${c.id}`} autoFocus maxLength={120} value={title} onChange={(e) => setTitle(e.target.value)} onKeyDown={(e) => e.key === "Escape" && (setRenaming(false), setTitle(c.title))} className="min-h-11 min-w-0 flex-1 rounded-xl bg-background px-2 text-sm outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring" />
          <button type="submit" className={SMALL_BTN} disabled={busy || !title.trim()}>{busy ? "Saving…" : "Save"}</button>
        </form>
      </li>
    );
  }

  return (
    <li className="relative">
      <div className={cn("group flex items-center rounded-2xl", active ? "bg-secondary/70" : "[@media(hover:hover)]:hover:bg-secondary/50")}>
        <button type="button" className={cn(ROW, "min-w-0 flex-1 pr-1")} aria-current={active ? "page" : undefined} onClick={onOpen}>
          <span className="min-w-0 flex-1">
            <span className={cn("block truncate", active && "font-medium")}>{c.title}</span>
            <span className="flex flex-wrap items-center gap-x-2 text-[12px] text-muted-foreground">
              {c.status && <StatusText tone={RUN_TONE[c.status]} label={RUN_LABEL[c.status]} className="text-[12px]" />}
              <When at={c.updatedAt} />
            </span>
          </span>
        </button>
        {c.mine !== false && (
          <PopMenu
            label={`More for ${c.title}`}
            items={[
              { id: "rename", label: "Rename", icon: Pencil, onSelect: () => (setTitle(c.title), setRenaming(true)) },
              c.archived
                ? { id: "restore", label: "Bring back", icon: ArchiveRestore, disabled: busy, onSelect: () => void patch({ archived: false }, "Chat is back in your list.") }
                : { id: "archive", label: "Archive", icon: Archive, disabled: busy, onSelect: () => void patch({ archived: true }, "Chat archived. Find it under Archived.") },
              { id: "delete", label: "Delete", icon: Trash2, danger: true, disabled: busy, onSelect: () => setAskDelete(true) },
            ]}
          />
        )}
      </div>
      <ConfirmDialog
        open={askDelete}
        onOpenChange={(o) => !busy && setAskDelete(o)}
        title="Delete this chat?"
        body="Its messages are deleted. Tasks that finished stay in Recent tasks and the activity log. A chat with a task still going can't be deleted; archive it instead."
        confirmLabel="Delete chat"
        cancelLabel="Keep it"
        busy={busy}
        onConfirm={remove}
      />
    </li>
  );
}
