"use client";
import { useState } from "react";
import { ExternalLink, Eye, EyeOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/shared/Toast";
import { adminApi } from "@/lib/client/admin-api";
import { LANDING_SECTIONS, type LandingConfig } from "@/lib/landing";
import { cn } from "@/lib/utils";
import { Card, CardTitle, Pill } from "./ui";
import { Switch } from "./Switch";

type Part = "sections";

const State = ({ on }: { on: boolean }) => (
  <Pill tone={on ? "ok" : "muted"}>
    {on ? <Eye className="h-3 w-3" aria-hidden /> : <EyeOff className="h-3 w-3" aria-hidden />}
    {on ? "Shown" : "Hidden"}
  </Pill>
);

/**
 * Landing section visibility. Saves one switch at a time and rolls back on error.
 */
export function LandingToggles({ initial }: { initial: LandingConfig }) {
  const toast = useToast();
  const [cfg, setCfg] = useState(initial);
  const [busy, setBusy] = useState<string | null>(null);

  async function flip(part: Part, key: string, v: boolean, label: string) {
    const prev = cfg;
    setCfg({ ...cfg, [part]: { ...cfg[part], [key]: v } });
    setBusy(`${part}.${key}`);
    try {
      const r = await adminApi<{ landing: LandingConfig }>("/api/admin/landing", { method: "PUT", json: { [part]: { [key]: v } } });
      setCfg(r.landing);
      toast(`${label} ${v ? "is back on" : "is hidden from"} the landing page.`);
    } catch (e) {
      setCfg(prev);
      toast((e as Error).message, "error");
    } finally {
      setBusy(null);
    }
  }

  const isOn = (part: Part, key: string) => (cfg[part] as Record<string, boolean>)?.[key] !== false;
  const shownCount = LANDING_SECTIONS.filter((s) => isOn("sections", s.id)).length;

  return (
    <div className="grid gap-4">
      <Card>
        <CardTitle
          hint={`${shownCount} of ${LANDING_SECTIONS.length} sections shown, top to bottom in page order.`}
          action={
            <Button asChild variant="outline" size="sm">
              <a href="/" target="_blank" rel="noopener noreferrer">
                Open the page <ExternalLink className="h-3.5 w-3.5" aria-hidden /><span className="sr-only">(opens in a new tab)</span>
              </a>
            </Button>
          }
        >
          Sections
        </CardTitle>
        <div className="-mx-5 overflow-x-auto px-5 sm:-mx-6 sm:px-6">
          <table className="w-full border-separate border-spacing-0 text-[13.5px]">
            <thead>
              <tr className="text-left text-[12px] font-semibold text-muted-foreground">
                <th scope="col" className="w-10 border-b border-border/60 pb-2 pr-2">#</th>
                <th scope="col" className="border-b border-border/60 pb-2 pr-3">Section</th>
                <th scope="col" className="hidden border-b border-border/60 pb-2 pr-3 md:table-cell">What it shows</th>
                <th scope="col" className="hidden border-b border-border/60 pb-2 pr-3 sm:table-cell">Status</th>
                <th scope="col" className="border-b border-border/60 pb-2 text-right">On the page</th>
              </tr>
            </thead>
            <tbody>
              {LANDING_SECTIONS.map((s, i) => {
                const on = isOn("sections", s.id);
                return (
                  <tr key={s.id} className={cn("transition-opacity", !on && "opacity-70")}>
                    <td className="border-b border-border/60 py-3 pr-2 align-middle font-mono text-[12px] tabular text-muted-foreground">{String(i + 1).padStart(2, "0")}</td>
                    <td className="border-b border-border/60 py-3 pr-3 align-middle">
                      <span className="font-medium">{s.label}</span>
                      {"core" in s && s.core && <span className="ml-2 text-[11.5px] text-muted-foreground">recommended</span>}
                      <span className="mt-0.5 block text-[12px] text-muted-foreground md:hidden">{s.shows}</span>
                    </td>
                    <td className="hidden border-b border-border/60 py-3 pr-3 align-middle text-muted-foreground md:table-cell">{s.shows}</td>
                    <td className="hidden border-b border-border/60 py-3 pr-3 align-middle sm:table-cell"><State on={on} /></td>
                    <td className="border-b border-border/60 py-3 text-right align-middle">
                      <Switch on={on} disabled={busy === `sections.${s.id}`} label={`Show ${s.label} on the landing page`} onChange={(v) => flip("sections", s.id, v, s.label)} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Card>

    </div>
  );
}
