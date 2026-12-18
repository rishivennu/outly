"use client";
import { useEffect, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/field";
import { useToast } from "@/components/shared/Toast";
import { ConfirmDialog } from "@/components/shared/ConfirmDialog";
import { DragToConfirm } from "@/components/ui/easy/DragToConfirm";
import { AvatarStack } from "@/components/ui/easy/AvatarStack";
import { adminApi } from "@/lib/client/admin-api";
import { ADMIN_ROLES, type AdminRole } from "@/lib/admin/perms";
import { Card, CardTitle, Pill, StatusBadge, Table, Tooltip, ago } from "./ui";

type A = { id: string; name: string; login: string; role: string; active: boolean; lastLoginAt: string | null; totpEnabledAt?: string | null };
const ROLES: AdminRole[] = [...ADMIN_ROLES];

export function TeamView({ initial, me, roles }: { initial: A[]; me: string; roles: { label: Record<AdminRole, string>; blurb: Record<AdminRole, string> } }) {
  const [team, setTeam] = useState(initial);
  const [form, setForm] = useState({ name: "", login: "", role: "support" as AdminRole, password: "" });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [del, setDel] = useState<A | null>(null);
  // R1521: turning off someone else's two-step sign-in, for a lost phone. It signs them out too.
  const [reset, setReset] = useState<A | null>(null);
  // R1288: removing someone signs them out at once, so Remove stays off until the slider is pulled across.
  const [armed, setArmed] = useState(false);
  useEffect(() => setArmed(false), [del]);
  const toast = useToast();

  async function add(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      const r = await adminApi<{ admin: any }>("/api/admin/team", { method: "POST", json: form });
      setTeam((t) => [...t, { ...r.admin, lastLoginAt: null }]);
      setForm({ name: "", login: "", role: "support", password: "" });
      toast(`${r.admin.name} can sign in now`);
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function patch(a: A, d: Partial<A> & { resetTwoStep?: true }) {
    try {
      const r = await adminApi<{ admin: A }>(`/api/admin/team/${a.id}`, { method: "PATCH", json: d });
      setTeam((t) => t.map((x) => (x.id === a.id ? { ...x, ...r.admin, lastLoginAt: x.lastLoginAt } : x)));
      toast("Saved");
    } catch (e: any) {
      toast(e.message, "error");
    }
  }
  async function resetTwoStep() {
    if (!reset) return;
    const a = reset;
    setReset(null);
    await patch(a, { resetTwoStep: true });
  }
  async function remove() {
    if (!del) return;
    try {
      await adminApi(`/api/admin/team/${del.id}`, { method: "DELETE" });
      setTeam((t) => t.filter((x) => x.id !== del.id));
      toast("Removed");
    } catch (e: any) {
      toast(e.message, "error");
    }
    setDel(null);
  }

  return (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-5">
      <div className="grid grid-cols-[minmax(0,1fr)] gap-3 sm:grid-cols-3">
        {ROLES.map((r) => (
          <Card key={r} as="div" className="p-4">
            <p className="font-display font-semibold">{roles.label[r]}</p>
            <p className="mt-1 text-[12.5px] text-muted-foreground">{roles.blurb[r]}</p>
          </Card>
        ))}
      </div>
      <Card>
        {/* R1288: the whole team at a glance; active members get the lime tint, the name shows on hover or focus. */}
        <CardTitle action={<AvatarStack className="shrink-0 pt-1" aria-label={`${team.length} admin${team.length === 1 ? "" : "s"}, ${team.filter((a) => a.active).length} active`} avatars={team.map((a) => ({ id: a.id, name: a.id === me ? `${a.name} (you)` : a.name, highlight: a.active }))} max={5} size="lg" moreLabel="more admins" />}>People</CardTitle>
        <Table label="Admin team" head={["Name", "Role", "Status", "2-step", "Last sign-in", ""]}>
          {team.map((a) => (
            <tr key={a.id}>
              <td><span className="block font-medium">{a.name}{a.id === me && <Pill className="ml-2" tone="lime">you</Pill>}</span><span className="font-mono text-[12px] text-muted-foreground">{a.login}</span></td>
              <td>
                <select aria-label={`Role for ${a.name}`} value={a.role} onChange={(e) => patch(a, { role: e.target.value })} className="h-9 rounded-full bg-secondary/60 px-3 text-[13px] font-semibold border border-border/60">
                  {ROLES.map((r) => <option key={r} value={r}>{roles.label[r]}</option>)}
                </select>
              </td>
              <td>
                <Button type="button" variant="ghost" size="sm" className="px-1 disabled:opacity-60" onClick={() => patch(a, { active: !a.active })} disabled={a.id === me} aria-label={`${a.name}: ${a.active ? "active, press to suspend" : "suspended, press to reactivate"}`}>
                  <StatusBadge status={a.active ? "active" : "suspended"} />
                </Button>
              </td>
              <td>
                {a.totpEnabledAt ? (
                  <span className="inline-flex items-center gap-1">
                    <Pill tone="lime">On</Pill>
                    {a.id !== me && <Button type="button" variant="ghost" size="sm" onClick={() => setReset(a)} aria-label={`Reset two-step sign-in for ${a.name}`}>Reset</Button>}
                  </span>
                ) : (
                  <span className="text-muted-foreground">Off</span>
                )}
              </td>
              <td className="text-muted-foreground">{ago(a.lastLoginAt)}</td>
              <td className="text-right">{a.id !== me && <Tooltip text="Remove"><Button variant="danger" size="icon-sm" aria-label={`Remove ${a.name}`} onClick={() => setDel(a)}><Trash2 className="h-4 w-4" aria-hidden /></Button></Tooltip>}</td>
            </tr>
          ))}
        </Table>
      </Card>
      <Card>
        <CardTitle hint="They can change their password after signing in.">Add an admin</CardTitle>
        <form onSubmit={add} className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div><Label htmlFor="tm-n">Name</Label><Input id="tm-n" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required /></div>
          <div><Label htmlFor="tm-l">Login</Label><Input id="tm-l" value={form.login} onChange={(e) => setForm({ ...form, login: e.target.value.toLowerCase() })} autoComplete="off" required /></div>
          <div>
            <Label htmlFor="tm-r">Role</Label>
            <select id="tm-r" value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value as AdminRole })} className="h-12 w-full rounded-2xl bg-secondary/60 px-3 text-[14px] border border-border/60">
              {ROLES.map((r) => <option key={r} value={r}>{roles.label[r]}</option>)}
            </select>
          </div>
          <div><Label htmlFor="tm-p">Temporary password</Label><Input id="tm-p" type="password" autoComplete="new-password" minLength={12} value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} required /></div>
          {err && <p role="alert" className="rounded-2xl bg-destructive/10 px-4 py-2.5 text-[13px] text-destructive sm:col-span-2 lg:col-span-4">{err}</p>}
          <div className="sm:col-span-2 lg:col-span-4"><Button type="submit" variant="lime" disabled={busy}><Plus className="h-4 w-4" aria-hidden />{busy ? "Adding…" : "Add admin"}</Button></div>
        </form>
      </Card>
      <ConfirmDialog open={!!reset} onOpenChange={(o) => !o && setReset(null)} title={`Reset two-step sign-in for ${reset?.name}?`} body="They are signed out and can sign in with their password alone until they set it up again. Only do this when they lost their phone and their recovery codes." confirmLabel="Reset" cancelLabel="Cancel" onConfirm={resetTwoStep} />
      <ConfirmDialog open={!!del} onOpenChange={(o) => !o && setDel(null)} title={`Remove ${del?.name}?`} body="They are signed out right away and can't sign in again." confirmLabel="Remove" disabled={!armed} extra={<DragToConfirm className="mt-4 max-w-none" actionType="unlock" variant="danger" label="Slide to unlock" ariaLabel={`Slide to unlock Remove ${del?.name ?? ""}`.trim()} confirmedLabel="Unlocked" autoResetDelay={0} isConfirmed={armed} onConfirm={() => setArmed(true)} />} onConfirm={remove} />
    </div>
  );
}
