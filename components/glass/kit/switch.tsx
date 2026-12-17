"use client";
// R1501: the glass switch for Outlly's own switches. A lazy chunk: only loaded while Liquid Glass is on.
import "../tw3-shim.css";
import "../glass-host.css";
import { useEffect, useRef, useState } from "react";
import { Switch } from "@/components/liquid-glass/controls/Switch";

export interface GlassSwitchProps {
  on: boolean;
  onChange?: (v: boolean) => void;
  /** The switch's accessible name (the row shows the words). */
  label: string;
  describedBy?: string;
  disabled?: boolean;
}

/** Outlly's lime as rgb(): the kit paints on a canvas, which reads colours, not CSS variables. */
function limeNow(): string | undefined {
  const probe = document.createElement("span");
  probe.style.color = "hsl(var(--lime))";
  probe.style.display = "none";
  document.body.appendChild(probe);
  const c = getComputedStyle(probe).color;
  probe.remove();
  return c && c !== "rgba(0, 0, 0, 0)" ? c : undefined;
}

/**
 * The kit's Switch, unlabelled (Outlly's rows carry the words), named for screen readers through the row's label.
 * The kit takes no aria props (copied verbatim), so the name is set on its button once it is in the page.
 */
export default function GlassSwitch({ on, onChange, label, describedBy, disabled }: GlassSwitchProps) {
  const box = useRef<HTMLSpanElement>(null);
  const [lime, setLime] = useState<string>();
  useEffect(() => {
    setLime(limeNow());
    // The theme can change while the page is open; the lime differs a little between light and dark.
    const watch = new MutationObserver(() => setLime(limeNow()));
    watch.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "data-theme"] });
    return () => watch.disconnect();
  }, []);
  useEffect(() => {
    const el = box.current?.querySelector("button");
    if (!el) return;
    el.setAttribute("aria-label", label);
    if (describedBy) el.setAttribute("aria-describedby", describedBy);
    else el.removeAttribute("aria-describedby");
  });
  return (
    <span ref={box} data-glass-switch="" className="inline-flex shrink-0">
      <Switch checked={on} onChange={onChange} label="" color={lime} size="md" disabled={disabled} />
    </span>
  );
}
