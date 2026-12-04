"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input, Label, Textarea } from "@/components/ui/field";
import { Sheet } from "@/components/shared/Sheet";
import { ConfirmDialog } from "@/components/shared/ConfirmDialog";
import { SwitchRow } from "@/components/admin/Switch";
import { useToast } from "@/components/shared/Toast";
import { adminApi } from "@/lib/client/admin-api";
import { ACCURACY, ENGINES, type EngineId } from "@/lib/seo/visibility";

const SELECT = "h-12 w-full cursor-pointer appearance-none rounded-2xl bg-secondary/60 px-4 text-base text-foreground field-edge focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[hsl(var(--ring))]";
const today = () => new Date().toISOString().slice(0, 10);
const lines = (s: string) => s.split(/[\n,]+/).map((x) => x.trim()).filter(Boolean);

export function RecordRunButton({ questions, preset }: { questions: readonly string[]; preset?: { question: string; engine: string } }) {
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [custom, setCustom] = useState(false);
  const [f, setF] = useState({ question: preset?.question ?? questions[0] ?? "", engine: (preset?.engine ?? "chatgpt") as EngineId, testedAt: today(), mentioned: false, accuracy: "" as "" | "accurate" | "partly" | "wrong", features: "", sources: "", missing: "", note: "" });
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((p) => ({ ...p, [k]: v }));
  const save = async () => {
    setBusy(true);
    setError("");
    try {
      await adminApi("/api/admin/seo/visibility", { method: "POST", json: { ...f, accuracy: f.mentioned ? f.accuracy : "", features: lines(f.features), sources: lines(f.sources) } });
      toast("Result recorded");
      setOpen(false);
      router.refresh();
    } catch (e: any) {
      setError(e?.message || "That didn't save.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Button variant={preset ? "ghost" : "lime"} size="sm" onClick={() => setOpen(true)}>{preset ? "Record" : "Record a result"}</Button>
      <Sheet open={open} onOpenChange={setOpen} title="Record an AI answer" description="Ask the question in a fresh chat, signed out where you can, then write down what the answer said.">
        <div className="grid gap-4">
          <div>
            <Label htmlFor="v-q">Question</Label>
            {custom ? <Input id="v-q" value={f.question} maxLength={300} onChange={(e) => set("question", e.target.value)} /> : (
              <select id="v-q" className={SELECT} value={f.question} onChange={(e) => set("question", e.target.value)}>
                {questions.map((q) => <option key={q} value={q}>{q}</option>)}
              </select>
            )}
            <Button variant="ghost" size="sm" className="mt-1.5" onClick={() => setCustom((c) => !c)}>{custom ? "Pick a test question" : "Ask another question"}</Button>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <Label htmlFor="v-e">Assistant</Label>
              <select id="v-e" className={SELECT} value={f.engine} onChange={(e) => set("engine", e.target.value as EngineId)}>
                {ENGINES.map((e) => <option key={e.id} value={e.id}>{e.label}</option>)}
              </select>
            </div>
            <div>
              <Label htmlFor="v-d">Date asked</Label>
              <Input id="v-d" type="date" value={f.testedAt} max={today()} onChange={(e) => set("testedAt", e.target.value)} />
            </div>
          </div>
          <SwitchRow label="Outlly was mentioned" on={f.mentioned} onChange={(v) => set("mentioned", v)} />
          {f.mentioned && (
            <div>
              <Label htmlFor="v-a">Accuracy</Label>
              <select id="v-a" className={SELECT} value={f.accuracy} onChange={(e) => set("accuracy", e.target.value as typeof f.accuracy)}>
                <option value="">Pick one</option>
                {ACCURACY.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
              </select>
            </div>
          )}
          <div>
            <Label htmlFor="v-f">Features named</Label>
            <Textarea id="v-f" rows={2} value={f.features} onChange={(e) => set("features", e.target.value)} />
            <p className="mt-1.5 text-[12.5px] text-muted-foreground">One per line or separated by commas.</p>
          </div>
          <div>
            <Label htmlFor="v-s">Sources cited</Label>
            <Textarea id="v-s" rows={3} value={f.sources} onChange={(e) => set("sources", e.target.value)} />
            <p className="mt-1.5 text-[12.5px] text-muted-foreground">Full URLs, one per line.</p>
          </div>
          <div>
            <Label htmlFor="v-m">Missing or wrong</Label>
            <Textarea id="v-m" rows={3} maxLength={2000} value={f.missing} onChange={(e) => set("missing", e.target.value)} />
          </div>
          <div>
            <Label htmlFor="v-n">Note</Label>
            <Textarea id="v-n" rows={2} maxLength={2000} value={f.note} onChange={(e) => set("note", e.target.value)} />
          </div>
          {error && <p role="alert" className="rounded-xl bg-destructive/10 px-3 py-2 text-[13px] text-[hsl(0_72%_38%)] dark:text-destructive">{error}</p>}
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
            <Button variant="lime" disabled={busy} onClick={save}>{busy ? "Saving..." : "Save"}</Button>
          </div>
        </div>
      </Sheet>
    </>
  );
}

export function DeleteRunButton({ id, label }: { id: string; label: string }) {
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  return (
    <>
      <Button variant="ghost" size="sm" onClick={() => setOpen(true)} aria-label={`Remove the entry for ${label}`}>Remove</Button>
      <ConfirmDialog open={open} onOpenChange={setOpen} title="Remove this entry?" body="The audit log keeps a copy." confirmLabel="Remove" busy={busy} onConfirm={async () => {
        setBusy(true);
        try {
          await adminApi(`/api/admin/seo/visibility/${encodeURIComponent(id)}`, { method: "DELETE" });
          toast("Removed");
          setOpen(false);
          router.refresh();
        } catch (e: any) {
          toast(e?.message || "That didn't work.", "error");
        } finally {
          setBusy(false);
        }
      }} />
    </>
  );
}
