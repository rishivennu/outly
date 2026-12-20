"use client";
import { useState } from "react";
import { Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Counter, Label, Textarea } from "@/components/ui/field";
import { useToast } from "@/components/shared/Toast";
import { adminApi } from "@/lib/client/admin-api";
import { NOTE_MAX } from "@/lib/admin/customers-core";
import { fmtDate } from "../ui";

export type NoteRow = { id: string; authorId: string; authorName: string; body: string; createdAt: string };

/** R1539: what the team knows about this customer. Staff only, newest first; the author or a super admin can delete one. */
export function CustomerNotes({ userId, initial, me, superAdmin }: { userId: string; initial: NoteRow[]; me: string; superAdmin: boolean }) {
  const toast = useToast();
  const [notes, setNotes] = useState(initial);
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState<string | null>(null);

  async function add(e: React.FormEvent) {
    e.preventDefault();
    if (!body.trim()) return;
    setBusy("add");
    try {
      const r = await adminApi<{ note: NoteRow }>(`/api/admin/users/${encodeURIComponent(userId)}/notes`, { method: "POST", json: { body } });
      setNotes((n) => [r.note, ...n]);
      setBody("");
    } catch (err) {
      toast((err as Error).message, "error");
    } finally {
      setBusy(null);
    }
  }

  async function remove(id: string) {
    setBusy(id);
    try {
      await adminApi(`/api/admin/users/${encodeURIComponent(userId)}/notes?note=${encodeURIComponent(id)}`, { method: "DELETE" });
      setNotes((n) => n.filter((x) => x.id !== id));
      toast("Note deleted.");
    } catch (err) {
      toast((err as Error).message, "error");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div>
      <form onSubmit={add} className="grid gap-2">
        <Label htmlFor="cn-body" className="sr-only">New note</Label>
        <Textarea id="cn-body" value={body} maxLength={NOTE_MAX} rows={3} onChange={(e) => setBody(e.target.value)} placeholder="Talked on WhatsApp, wants Reels scheduling in Telugu..." />
        <div className="flex items-center justify-between gap-3">
          <Counter value={body.length} max={NOTE_MAX} />
          <Button type="submit" size="sm" variant="primary" className="min-h-11" disabled={!body.trim() || busy === "add"}>
            {busy === "add" ? "Saving..." : "Add note"}
          </Button>
        </div>
      </form>
      {notes.length === 0 ? (
        <p className="mt-4 text-[13px] text-muted-foreground">No notes yet. Only the team sees them.</p>
      ) : (
        <ul className="mt-4 divide-y divide-[hsl(var(--cx-edge))]">
          {notes.map((n) => (
            <li key={n.id} className="flex items-start gap-3 py-3">
              <div className="min-w-0 flex-1">
                <p className="whitespace-pre-wrap text-[13.5px] [overflow-wrap:anywhere]">{n.body}</p>
                <p className="mt-1 text-[11.5px] text-muted-foreground">{n.authorName} · {fmtDate(n.createdAt, true)} IST</p>
              </div>
              {(n.authorId === me || superAdmin) && (
                <Button type="button" size="icon-sm" variant="ghost" aria-label="Delete this note" disabled={busy === n.id} onClick={() => void remove(n.id)}>
                  <Trash2 className="h-4 w-4" aria-hidden />
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
