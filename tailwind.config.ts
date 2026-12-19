import type { Config } from "tailwindcss";

const config: Config = {
  darkMode: ["class"],
  // hover: styles only where a pointer really hovers; on phones a tapped button kept its hover fill (1043)
  future: { hoverOnlyWhenSupported: true },
  content: ["./app/**/*.{ts,tsx}", "./components/**/*.{ts,tsx}", "./lib/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        background: "hsl(var(--background))",
        foreground: "hsl(var(--foreground))",
        card: { DEFAULT: "hsl(var(--card))", foreground: "hsl(var(--card-foreground))" },
        popover: { DEFAULT: "hsl(var(--popover))", foreground: "hsl(var(--popover-foreground))" },
        primary: { DEFAULT: "hsl(var(--primary))", foreground: "hsl(var(--primary-foreground))" },
        secondary: { DEFAULT: "hsl(var(--secondary))", foreground: "hsl(var(--secondary-foreground))" },
        muted: { DEFAULT: "hsl(var(--muted))", foreground: "hsl(var(--muted-foreground))" },
        accent: { DEFAULT: "hsl(var(--accent))", foreground: "hsl(var(--accent-foreground))" },
        destructive: { DEFAULT: "hsl(var(--destructive))", foreground: "hsl(var(--destructive-foreground))" },
        border: "hsl(var(--border))",
        input: "hsl(var(--input))",
        ring: "hsl(var(--ring))",
        instagram: "hsl(var(--instagram))",
        youtube: "hsl(var(--youtube))",
        tiktok: "hsl(var(--tiktok))",
        facebook: "hsl(var(--facebook))",
        threads: "hsl(var(--threads))",
        linkedin: "hsl(var(--linkedin))",
        x: "hsl(var(--x))",
        success: { DEFAULT: "hsl(var(--success))", ink: "hsl(var(--success-ink))" },
        warning: { DEFAULT: "hsl(var(--warning))", ink: "hsl(var(--warning-ink))" },
        lime: { DEFAULT: "hsl(var(--lime))", ink: "hsl(var(--lime-ink))", foreground: "hsl(var(--lime-foreground))" },
        lavender: "hsl(var(--lavender))",
        cyan: "hsl(var(--cyan))",
        pink: "hsl(var(--pink))",
      },
      borderRadius: {
        "4xl": "2rem",
        "5xl": "2.5rem",
        "6xl": "3rem",
      },
      fontFamily: {
        sans: ["var(--font-body)", "system-ui", "sans-serif"],
        display: ["var(--font-display)", "var(--font-body)", "system-ui", "sans-serif"],
        serif: ["var(--font-serif)", "Georgia", "serif"],
      },
      letterSpacing: { tightest: "-0.045em" },
      // 1119 motion tokens (lib/motion/tokens.ts, --m-* in globals.css). A bare `transition` now uses the token
      // hover timing and the shared ease-out; `duration-menu`, `ease-swap` etc. name the rest of the table.
      transitionTimingFunction: {
        DEFAULT: "var(--m-ease-out)",
        out: "var(--m-ease-out)",
        in: "var(--m-ease-in)",
        swap: "var(--m-ease-swap)",
        std: "var(--m-ease-std)",
      },
      transitionDuration: {
        DEFAULT: "var(--m-hover)",
        press: "var(--m-press)",
        hover: "var(--m-hover)",
        menu: "var(--m-menu)",
        nav: "var(--m-nav)",
        page: "var(--m-page)",
        card: "var(--m-card)",
        section: "var(--m-section)",
      },
      keyframes: {
        float: {
          "0%, 100%": { transform: "translateY(0) rotate(var(--rot, 0deg))" },
          "50%": { transform: "translateY(-10px) rotate(var(--rot, 0deg))" },
        },
        shimmer: { "0%": { backgroundPosition: "200% 0" }, "100%": { backgroundPosition: "-200% 0" } },
        pulseSoft: { "0%, 100%": { opacity: "0.55" }, "50%": { opacity: "1" } },
      },
      animation: {
        float: "float 6s ease-in-out infinite",
        shimmer: "shimmer 2.4s linear infinite",
        "pulse-soft": "pulseSoft 1.8s ease-in-out infinite",
      },
    },
  },
  // 1143 (Astryx DR3): `touch:` is a phone or tablet held in the hand, narrower than the desktop breakpoint and with a
  // finger for a pointer. Compact controls use it to reach the 44px touch target there and stay compact on desktop.
  plugins: [
    require("tailwindcss-animate"),
    require("tailwindcss/plugin")(({ addVariant }: { addVariant: (name: string, def: string) => void }) => addVariant("touch", "@media (pointer: coarse) and (max-width: 1023.98px)")),
    // R1530: `pwa:` is Outlly opened from the Home Screen (html[data-pwa], set by the head script before first paint) on a
    // phone or tablet. The website in a browser and the Android app never match it.
    require("tailwindcss/plugin")(({ addVariant }: { addVariant: (name: string, def: string) => void }) => addVariant("pwa", "@media (max-width: 1023.98px) { html[data-pwa] & }")),
  ],
};
export default config;
