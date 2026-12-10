import type { CSSProperties } from "react";
import { cn } from "@/lib/utils";
import { isCredentialPlatform, isPlatform, type CredentialPlatform, type Platform } from "@/lib/domain";
import { OutlyMark } from "./Logo";

/**
 * Official brand marks. Paths are the companies' own logos as published by Simple Icons (CC0),
 * LinkedIn from its last Simple Icons release. Metricool and Later are not in that set, so they use
 * their own published app icons from /public/brands. Used nominatively: to name the product, never
 * to suggest endorsement.
 */
export const BRAND_PATH = {
  instagram:
    "M7.0301.084c-1.2768.0602-2.1487.264-2.911.5634-.7888.3075-1.4575.72-2.1228 1.3877-.6652.6677-1.075 1.3368-1.3802 2.127-.2954.7638-.4956 1.6365-.552 2.914-.0564 1.2775-.0689 1.6882-.0626 4.947.0062 3.2586.0206 3.6671.0825 4.9473.061 1.2765.264 2.1482.5635 2.9107.308.7889.72 1.4573 1.388 2.1228.6679.6655 1.3365 1.0743 2.1285 1.38.7632.295 1.6361.4961 2.9134.552 1.2773.056 1.6884.069 4.9462.0627 3.2578-.0062 3.668-.0207 4.9478-.0814 1.28-.0607 2.147-.2652 2.9098-.5633.7889-.3086 1.4578-.72 2.1228-1.3881.665-.6682 1.0745-1.3378 1.3795-2.1284.2957-.7632.4966-1.636.552-2.9124.056-1.2809.0692-1.6898.063-4.948-.0063-3.2583-.021-3.6668-.0817-4.9465-.0607-1.2797-.264-2.1487-.5633-2.9117-.3084-.7889-.72-1.4568-1.3876-2.1228C21.2982 1.33 20.628.9208 19.8378.6165 19.074.321 18.2017.1197 16.9244.0645 15.6471.0093 15.236-.005 11.977.0014 8.718.0076 8.31.0215 7.0301.0839m.1402 21.6932c-1.17-.0509-1.8053-.2453-2.2287-.408-.5606-.216-.96-.4771-1.3819-.895-.422-.4178-.6811-.8186-.9-1.378-.1644-.4234-.3624-1.058-.4171-2.228-.0595-1.2645-.072-1.6442-.079-4.848-.007-3.2037.0053-3.583.0607-4.848.05-1.169.2456-1.805.408-2.2282.216-.5613.4762-.96.895-1.3816.4188-.4217.8184-.6814 1.3783-.9003.423-.1651 1.0575-.3614 2.227-.4171 1.2655-.06 1.6447-.072 4.848-.079 3.2033-.007 3.5835.005 4.8495.0608 1.169.0508 1.8053.2445 2.228.408.5608.216.96.4754 1.3816.895.4217.4194.6816.8176.9005 1.3787.1653.4217.3617 1.056.4169 2.2263.0602 1.2655.0739 1.645.0796 4.848.0058 3.203-.0055 3.5834-.061 4.848-.051 1.17-.245 1.8055-.408 2.2294-.216.5604-.4763.96-.8954 1.3814-.419.4215-.8181.6811-1.3783.9-.4224.1649-1.0577.3617-2.2262.4174-1.2656.0595-1.6448.072-4.8493.079-3.2045.007-3.5825-.006-4.848-.0608M16.953 5.5864A1.44 1.44 0 1 0 18.39 4.144a1.44 1.44 0 0 0-1.437 1.4424M5.8385 12.012c.0067 3.4032 2.7706 6.1557 6.173 6.1493 3.4026-.0065 6.157-2.7701 6.1506-6.1733-.0065-3.4032-2.771-6.1565-6.174-6.1498-3.403.0067-6.156 2.771-6.1496 6.1738M8 12.0077a4 4 0 1 1 4.008 3.9921A3.9996 3.9996 0 0 1 8 12.0077",
  youtube:
    "M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z",
  x: "M14.234 10.162 22.977 0h-2.072l-7.591 8.824L7.251 0H.258l9.168 13.343L.258 24H2.33l8.016-9.318L16.749 24h6.993zm-2.837 3.299-.929-1.329L3.076 1.56h3.182l5.965 8.532.929 1.329 7.754 11.09h-3.182z",
  tiktok:
    "M12.525.02c1.31-.02 2.61-.01 3.91-.02.08 1.53.63 3.09 1.75 4.17 1.12 1.11 2.7 1.62 4.24 1.79v4.03c-1.44-.05-2.89-.35-4.2-.97-.57-.26-1.1-.59-1.62-.93-.01 2.92.01 5.84-.02 8.75-.08 1.4-.54 2.79-1.35 3.94-1.31 1.92-3.58 3.17-5.91 3.21-1.43.08-2.86-.31-4.08-1.03-2.02-1.19-3.44-3.37-3.65-5.71-.02-.5-.03-1-.01-1.49.18-1.9 1.12-3.72 2.58-4.96 1.66-1.44 3.98-2.13 6.15-1.72.02 1.48-.04 2.96-.04 4.44-.99-.32-2.15-.23-3.02.37-.63.41-1.11 1.04-1.36 1.75-.21.51-.15 1.07-.14 1.61.24 1.64 1.82 3.02 3.5 2.87 1.12-.01 2.19-.66 2.77-1.61.19-.33.4-.67.41-1.06.1-1.79.06-3.57.07-5.36.01-4.03-.01-8.05.02-12.07z",
  threads:
    "M18.263 11.097c-.03-3.486-1.92-5.586-5.111-5.586-2.13 0-3.922.963-4.863 2.499l2.062 1.438c.535-.843 1.272-1.543 2.628-1.543 1.528 0 2.318.85 2.544 2.431a15 15 0 0 0-2.236-.173c-4.125 0-6.068 1.867-6.068 4.336s1.943 3.99 4.804 3.99c3.139 0 5.013-2.115 5.781-4.735.798.361 1.348 1.204 1.348 2.47 0 3.387-3.907 5.232-7.22 5.232-4.885 0-8.077-3.207-8.077-8.424 0-6.392 4.223-10.487 9.9-10.487 3.808 0 5.69 1.671 6.97 3.914l2.108-1.475C21.44 2.078 18.331 0 13.663 0 6.227 0 1.168 5.277 1.168 12.934c0 7 4.953 11.066 10.856 11.066 4.878 0 9.809-2.846 9.809-7.716 0-2.545-1.46-4.231-3.569-5.187m-6.33 4.855c-1.077 0-2.026-.512-2.026-1.453 0-1.483 1.822-1.934 3.606-1.934.678 0 1.34.045 1.927.173-.422 1.927-1.671 3.215-3.508 3.214Z",
  facebook:
    "M9.101 23.691v-7.98H6.627v-3.667h2.474v-1.58c0-4.085 1.848-5.978 5.858-5.978.401 0 .955.042 1.468.103a8.68 8.68 0 0 1 1.141.195v3.325a8.623 8.623 0 0 0-.653-.036 26.805 26.805 0 0 0-.733-.009c-.707 0-1.259.096-1.675.309a1.686 1.686 0 0 0-.679.622c-.258.42-.374.995-.374 1.752v1.297h3.919l-.386 2.103-.287 1.564h-3.246v8.245C19.396 23.238 24 18.179 24 12.044c0-6.627-5.373-12-12-12s-12 5.373-12 12c0 5.628 3.874 10.35 9.101 11.647Z",
  /** The "in" letters only (the logo's blue square is the tile). */
  linkedin:
    "M20.447 20.452h-3.554v-5.569c0-1.328-.027-3.037-1.852-3.037-1.853 0-2.136 1.445-2.136 2.939v5.667H9.351V9h3.414v1.561h.046c.477-.9 1.637-1.85 3.37-1.85 3.601 0 4.267 2.37 4.267 5.455v6.286zM5.337 7.433c-1.144 0-2.063-.926-2.063-2.065 0-1.138.92-2.063 2.063-2.063 1.14 0 2.064.925 2.064 2.063 0 1.139-.925 2.065-2.064 2.065zm1.782 13.019H3.555V9h3.564v11.452z",
  buffer: "M1.371 5.476L11.943 0l10.686 5.476-10.686 5.495zm3.36 4.81l7.212 3.547 7.288-3.547 3.398 1.655-10.686 5.202L1.371 11.94zm0 6.171l7.212 3.911 7.288-3.91 3.398 1.815L11.943 24 1.371 18.273z",
  hootsuite:
    "M11.417 11.14c.505.75.28 1.572-.38 2.017-.66.444-1.505.343-2.01-.407-.506-.75-.282-1.572.378-2.017.66-.444 1.506-.343 2.012.407zm5.017-.274c-.66.444-.884 1.266-.379 2.016.506.75 1.352.852 2.012.407.66-.444.884-1.266.379-2.016-.506-.75-1.352-.852-2.012-.407zm7.422-7.086L19.03 6.638l.236.272c2.224 2.613 3.591 6.409 4.247 8.606a4.362 4.362 0 0 1-.638 3.8C21.449 21.295 18.398 24 12.369 24c-6.58 0-10-3.25-11.644-5.251a3.117 3.117 0 0 1-.51-3.067c.909-2.444 2.766-7.126 4.257-8.825a13.158 13.158 0 0 1 2.897-2.478L2.4.534c-.27-.208-.034-.632.285-.513l8.077 3.006c.38-.066.758-.1 1.13-.1 1.407 0 2.737.307 4.074 1.084l7.744-.695c.266-.024.378.331.147.464zm-8.218 13.656a4.126 4.126 0 0 1-3.316-.232c-.073-.037-.143.055-.087.115.457.49 1.273 1.35 1.766 1.775.102.088.259.077.35-.023l1.369-1.512c.053-.059-.008-.15-.082-.123zm.24-1.156-1.796-2.018a.34.34 0 0 0-.513.008l-1.44 1.716a.18.18 0 0 0 .031.262c.333.239 1.148.76 1.942.76.734 0 1.402-.285 1.724-.447a.18.18 0 0 0 .052-.281zm1.616-8.409c-.3-.034-.603.035-.862.188l-1.808 1.07c-.45.268-1.02.231-1.432-.091L11.819 7.82a4.669 4.669 0 0 0-1.776-.858c-2.698-.638-4.532.78-5.914 3.44-1.32 2.539-.583 6.184 2.672 7.05 3.438.914 5.71-2.903 6.618-4.175a.439.439 0 0 1 .712-.002c1.408 1.916 3.306 3.968 5.34 3.557 2.656-.535 2.342-3.905 1.512-5.7-.735-1.588-1.83-3.074-3.49-3.262z",
  /**
   * R1426/R1427: Bluesky and Telegram are not in that set, and their own files are not ours to ship, so these two
   * are simple marks drawn here: a butterfly for Bluesky, a paper plane for Telegram. Used to name the platform.
   */
  bluesky: "M12 10.6C10.2 7.1 6.6 2.9 3.6 2.6 1.9 2.4 1.2 3.6 1.4 5.6 1.6 7.6 2.2 10.4 4.6 11.5 6.3 12.3 8.4 12.1 9.6 11.7 7.2 12.6 4.2 13.6 5.5 16.8 6.8 19.9 9.6 20.8 11 17.4 11.5 16.2 11.8 14.9 12 13.9 12.2 14.9 12.5 16.2 13 17.4 14.4 20.8 17.2 19.9 18.5 16.8 19.8 13.6 16.8 12.6 14.4 11.7 15.6 12.1 17.7 12.3 19.4 11.5 21.8 10.4 22.4 7.6 22.6 5.6 22.8 3.6 22.1 2.4 20.4 2.6 17.4 2.9 13.8 7.1 12 10.6Z",
  telegram: "M5.4 11.7 17.2 7.1C17.8 6.9 18.3 7.2 18.1 8.1L16.1 17.4C16 18 15.4 18.2 14.9 17.9L11.8 15.6 10.3 17C10.1 17.2 9.9 17.3 9.6 17.3L9.8 14.1 15.6 8.9C15.9 8.6 15.5 8.5 15.2 8.7L8 13.2 4.9 12.3C4.2 12.1 4.2 11.6 5.4 11.7Z",
} as const;

export type Brand = keyof typeof BRAND_PATH | "metricool" | "later" | "outly";

/**
 * R1210: the platforms' own full-colour logos, from the official files supplied 11-19: public/brand/logos, each trimmed
 * to its mark and fitted in 256 px, otherwise unaltered (LinkedIn without the registered mark, TikTok without the
 * wordmark). X, TikTok and Threads are black marks, so each also comes reversed for dark surfaces ("-dark").
 * scripts/brand-platform-icons.mjs makes the notification icons from the same files.
 */
export const LOGO_SIZE: Record<Platform, readonly [number, number]> = {
  instagram: [256, 256],
  youtube: [256, 180],
  x: [256, 231],
  tiktok: [227, 256],
  threads: [256, 256],
  facebook: [256, 256],
  linkedin: [255, 256],
  bluesky: [256, 256],
  telegram: [256, 256],
};

/**
 * R1426/R1427: these two have no file in public/brand/logos, so their mark is drawn inline from BRAND_PATH.
 * Each one carries its own background, so it reads on a light card, a dark card and a white plate alike:
 * the Bluesky butterfly in its blue, the Telegram plane in white on its blue disc.
 */
const MARK: Record<CredentialPlatform, { fg: string; disc?: string }> = {
  bluesky: { fg: "#1185FE" },
  telegram: { fg: "#FFFFFF", disc: "#229ED9" },
};
const REVERSED: ReadonlySet<Platform> = new Set<Platform>(["x", "tiktok", "threads"]);
export const logoSrc = (p: Platform, dark = false) => `/brand/logos/${p}${dark && REVERSED.has(p) ? "-dark" : ""}.webp`;
/**
 * The background a logo sits on. "auto" follows the site theme; "light"/"dark" are the same in both themes;
 * "inverse" is the opposite of the theme (a selected `bg-foreground` chip: dark in the light theme, light in the dark).
 */
export type LogoSurface = "auto" | "light" | "dark" | "inverse";

/** A platform's logo, sized by the caller's className or style. Decorative: the name is always beside it in text. */
export function PlatformLogo({ platform, className, surface = "auto", style }: { platform: Platform; className?: string; surface?: LogoSurface; style?: CSSProperties }) {
  const [w, h] = LOGO_SIZE[platform];
  if (isCredentialPlatform(platform)) {
    const m = MARK[platform];
    return (
      <svg viewBox="0 0 24 24" width={w} height={h} className={cn("select-none", className)} style={style} aria-hidden="true" focusable="false">
        {m.disc && <circle cx="12" cy="12" r="12" fill={m.disc} />}
        <path d={BRAND_PATH[platform]} fill={m.fg} />
      </svg>
    );
  }
  const img = (dark: boolean, show?: string) => (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={logoSrc(platform, dark)} alt="" aria-hidden="true" width={w} height={h} loading="lazy" decoding="async" draggable={false} className={cn("select-none object-contain", className, show)} style={style} />
  );
  if (!REVERSED.has(platform) || surface === "light" || surface === "dark") return img(surface === "dark");
  // Both are in the page and CSS shows the one for the theme, so a server render never shows the wrong one.
  const inv = surface === "inverse";
  return (
    <>
      {img(inv, "dark:hidden")}
      {img(!inv, "hidden dark:inline-block")}
    </>
  );
}

/** One-colour mark in currentColor. */
export function BrandGlyph({ brand, className }: { brand: keyof typeof BRAND_PATH; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden="true" focusable="false" fill="currentColor">
      <path d={BRAND_PATH[brand]} />
    </svg>
  );
}

/**
 * R1210: a platform's logo on its app-icon tile. `fill`: the logo is a tile already (Instagram, Threads, LinkedIn)
 * and fills it; the rest sit on a white tile at `s` of its width. Kept in step with scripts/brand-platform-icons.mjs.
 */
export const LOGO_TILE: Record<Platform, { fill?: boolean; s: number }> = {
  instagram: { fill: true, s: 1 },
  threads: { fill: true, s: 1 },
  linkedin: { fill: true, s: 1 },
  youtube: { s: 0.68 },
  facebook: { s: 0.7 },
  x: { s: 0.5 },
  tiktok: { s: 0.56 },
  bluesky: { s: 0.7 },
  telegram: { s: 0.94 },
};

/** How the other brands dress their own app icon: tile colour, mark colour, mark scale. */
const TILE: Record<"buffer" | "hootsuite", { bg: string; fg: string; s: number }> = {
  buffer: { bg: "#fff", fg: "#231F20", s: 0.56 },
  hootsuite: { bg: "#FF4C46", fg: "#fff", s: 0.6 },
};

/**
 * The brand as an app-icon tile (iOS squircle proportions), in the brand's own colours in both
 * themes, the way a home screen shows it. Decorative: the name always sits next to it in text.
 */
export function AppIcon({ brand, size = 44, className }: { brand: Brand; size?: number; className?: string }) {
  const box = { width: size, height: size };
  const base = "relative inline-grid shrink-0 place-items-center overflow-hidden rounded-[23%] app-icon";
  if (brand === "outly") return <OutlyMark size={size} className={className} />; // bare rocket, no tile (10-12f)
  if (brand === "metricool" || brand === "later")
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={`/brands/${brand}.webp`} alt="" aria-hidden="true" width={size} height={size} loading="lazy" decoding="async" className={cn(base, className)} style={box} />;
  if (isPlatform(brand)) {
    const l = LOGO_TILE[brand];
    return (
      <span className={cn(base, !l.fill && "bg-white", className)} style={box} aria-hidden="true">
        {l.fill ? (
          <PlatformLogo platform={brand} surface="light" className="h-full w-full object-cover" />
        ) : (
          <PlatformLogo platform={brand} surface="light" style={{ width: `${l.s * 100}%`, height: `${l.s * 100}%` }} />
        )}
      </span>
    );
  }
  const t = TILE[brand as "buffer" | "hootsuite"];
  const g = Math.round(size * t.s);
  return (
    <span className={cn(base, className)} style={{ ...box, background: t.bg }} aria-hidden="true">
      <span style={{ width: g, height: g, color: t.fg }}>
        <BrandGlyph brand={brand as "buffer" | "hootsuite"} className="h-full w-full" />
      </span>
    </span>
  );
}
