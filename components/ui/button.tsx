"use client";
import * as React from "react";
import { Slot, Slottable } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";
import { useGlass } from "@/components/glass/UiStyleProvider";
import { GlassLayerSlot } from "@/components/glass/lazy";

/*
 * R1214: on the phone (under 1024px) every variant is liquid glass (globals.css .gbtn*): lime = the one action,
 * primary = a firm action in the theme's ink, subtle/outline = frosted glass, danger = a red tint, ghost = text
 * (no glass) unless it is an icon button, which is a glass circle. The classes are inert on desktop, where the
 * 11-19 buttons stay as they are. Handlers, routes, loading and disabled states are untouched.
 */
const GLASS: Record<string, string> = { primary: "gbtn gbtn-primary", lime: "gbtn gbtn-lime", energy: "gbtn gbtn-lime", subtle: "gbtn", outline: "gbtn", danger: "gbtn gbtn-danger" };
const buttonVariants = cva(
  "ripple-host btn-lift relative inline-flex select-none items-center justify-center gap-2 whitespace-nowrap rounded-full font-medium transition-[transform,translate,background-color,color,box-shadow,opacity] duration-press ease-out active:scale-[0.96] disabled:pointer-events-none disabled:text-muted-foreground [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        primary: "bg-primary text-primary-foreground hover:bg-primary/90 disabled:[background:hsl(var(--secondary))] disabled:text-muted-foreground disabled:shadow-none disabled:brightness-100 disabled:ring-1 disabled:ring-inset disabled:ring-border",
        /** The Outlly action. Lime fill, lime-foreground ink, lime glow. */
        lime: "lime-bg lime-glow font-semibold hover:brightness-[1.06] disabled:[background:hsl(var(--secondary))] disabled:text-muted-foreground disabled:shadow-none disabled:brightness-100 disabled:ring-1 disabled:ring-inset disabled:ring-border",
        energy: "energy-bg text-[hsl(var(--lime-foreground))] font-semibold shadow-[0_10px_40px_-12px_hsl(var(--energy-b)/0.7)] hover:shadow-[0_14px_50px_-10px_hsl(var(--energy-b)/0.85)] disabled:[background:hsl(var(--secondary))] disabled:text-muted-foreground disabled:shadow-none disabled:brightness-100 disabled:ring-1 disabled:ring-inset disabled:ring-border",
        subtle: "bg-secondary text-secondary-foreground hover:bg-secondary/70 hairline",
        ghost: "text-muted-foreground hover:bg-secondary hover:text-foreground",
        outline: "hairline text-foreground hover:bg-secondary",
        // Light mode ink is a shade deeper than --destructive: on its own 15% tint the base red is 4.27:1.
        danger: "bg-destructive/15 text-[hsl(0_72%_38%)] hover:bg-destructive/25 dark:text-destructive",
      },
      size: {
        sm: "h-9 px-3.5 text-[13px] touch:h-11",
        md: "h-11 px-5 text-sm",
        lg: "h-14 px-7 text-base",
        xl: "h-16 px-9 text-lg",
        icon: "h-11 w-11",
        "icon-sm": "h-9 w-9 touch:h-11 touch:w-11",
      },
    },
    defaultVariants: { variant: "subtle", size: "md" },
  },
);

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof buttonVariants> {
  asChild?: boolean;
}

/*
 * R1501: with Liquid Glass on (Settings > Personalization), every button but a ghost carries a real glass layer
 * (components/liquid-glass, lazy): filled variants are tinted glass of their own colour, outline is clear glass that
 * bends the page. It keeps its own look until the first frame draws, and for good without WebGL2. The phone's CSS
 * glass (.gbtn) steps aside for it. Classic renders exactly as before.
 */
const MATERIAL = { outline: "clear" } as const;

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(({ className, variant, size, asChild, children, ...props }, ref) => {
  const Comp = asChild ? Slot : "button";
  const v = variant ?? "subtle";
  const glassOn = useGlass() && v !== "ghost";
  const phone = glassOn ? null : cn(GLASS[v], (size === "icon" || size === "icon-sm") && "gbtn-icon");
  const layer = glassOn ? <GlassLayerSlot material={v === "outline" ? MATERIAL.outline : "tinted"} /> : null;
  const cls = cn(buttonVariants({ variant, size }), phone, className);
  if (!layer) return <Comp ref={ref} className={cls} {...props}>{children}</Comp>;
  // The layer must be the host's first child; with asChild it goes inside the child element (Radix Slottable).
  return asChild ? (
    <Comp ref={ref} data-glass-host="" className={cls} {...props}>
      {layer}
      <Slottable>{children}</Slottable>
    </Comp>
  ) : (
    <Comp ref={ref} data-glass-host="" className={cls} {...props}>
      {layer}
      {children}
    </Comp>
  );
});
Button.displayName = "Button";
export { buttonVariants };
