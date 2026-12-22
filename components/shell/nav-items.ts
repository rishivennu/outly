import { Activity, AtSign, BarChart3, Bot, CalendarDays, Clapperboard, ClipboardCheck, CreditCard, Globe, Handshake, Home, LayoutGrid, LifeBuoy, Link2, MessageSquareReply, MessagesSquare, Plus, Radio, Scissors, Settings, ShieldCheck, SlidersHorizontal, Sparkles, UserRound, type LucideIcon } from "lucide-react";

/**
 * Navigation data shared by the classic sidebar, the pulse rail (1100), the phone tab bar and the account
 * menus, so a section is added or renamed in one place.
 */
export type NavItem = { href: string; label: string; icon: LucideIcon };

export const MAIN: NavItem[] = [
  { href: "/home", label: "Home", icon: Home },
  { href: "/create", label: "Create", icon: Plus },
  // R1322: the Shorts Clipper makes the posts Create publishes, so it sits right after it.
  { href: "/clipper", label: "Clipper", icon: Scissors },
  // R1562: the video Editor (projects, then the timeline), next to the Clipper. Shown only while its admin switch is on: see studioItems.
  { href: "/editor", label: "Editor", icon: Clapperboard },
  { href: "/content", label: "Content", icon: LayoutGrid },
  { href: "/calendar", label: "Calendar", icon: CalendarDays },
  { href: "/analytics", label: "Analytics", icon: BarChart3 },
  // R1238: Content Intelligence reads the same published posts Analytics counts, so it sits straight after it.
  { href: "/intelligence", label: "Intelligence", icon: Sparkles },
  { href: "/profile-review", label: "Profile Review", icon: Activity },
  { href: "/inbox", label: "Inbox", icon: MessagesSquare },
  // R1464: keyword auto-replies, out from under Agent into a section of their own, next to the comments they answer.
  // Shown only once they are open on Outlly (or to a super admin trying them): see studioItems.
  { href: "/auto-replies", label: "Auto-replies", icon: MessageSquareReply },
  { href: "/approvals", label: "Approvals", icon: ClipboardCheck },
  // R1410: the Agent prepares, schedules and answers on the creator's behalf, with approvals, so it sits after them.
  { href: "/agent", label: "Agent", icon: Bot },
  // R1479: who is on Outlly right now (real counts, countries only). Shown only while its admin switch is on: see studioItems.
  { href: "/live", label: "Live", icon: Radio },
];

/** Sections that show only while a switch is on (FeaturesProvider). */
export type NavGates = { autoReplies: boolean; live?: boolean; editor?: boolean };

/** MAIN as this studio sees it: R1464 Auto-replies only once they are open (the page itself still answers by link); R1479 Live only while its switch is on; R1562 Editor the same. */
export function studioItems(gates: NavGates): NavItem[] {
  return MAIN.filter((m) => (m.href !== "/auto-replies" || gates.autoReplies) && (m.href !== "/live" || !!gates.live) && (m.href !== "/editor" || !!gates.editor));
}

/**
 * The sidebar's Workspace group. Teammates never see the owner's accounts. R1464: Billing, My Partnerships and Help
 * centre left it for the account menu (under the profile picture), where they already were, so the rail's list is
 * three rows shorter and reaches its end with less scrolling.
 */
export function workspaceItems(teammate: boolean): NavItem[] {
  return [
    ...(teammate ? [] : [
      { href: "/accounts", label: "Connected accounts", icon: Link2 },
      // R1457: the creator's public page at /@handle.
      { href: "/link-in-bio", label: "Link in bio", icon: AtSign },
    ]),
    { href: "/settings", label: "Settings", icon: Settings },
  ];
}

/**
 * The account menu (1100): desktop dropdown on the rail's profile and the phone drawer. Settings deep links
 * open the right category (?tab=, read on the server so there is no flash of Profile).
 */
export function accountItems(teammate: boolean): { account: NavItem[]; more: (NavItem & { external?: boolean })[] } {
  return {
    account: [
      { href: "/settings?tab=profile", label: "My profile", icon: UserRound },
      { href: "/settings?tab=security", label: "Account settings", icon: ShieldCheck },
      { href: "/settings?tab=personalization", label: "Preferences", icon: SlidersHorizontal },
    ],
    more: [
      ...(teammate ? [] : [{ href: "/billing", label: "Billing & Subscription", icon: CreditCard }]),
      { href: "/dashboard/partnerships", label: "My Partnerships", icon: Handshake },
      { href: "/support", label: "Help & Support", icon: LifeBuoy },
      { href: "/", label: "Outlly website", icon: Globe, external: true },
    ],
  };
}

/** Animated-icon names for the pulse shell (1080), by route. */
export const ANIM: Record<string, string> = { "/home": "home", "/create": "plus", "/content": "content", "/calendar": "calendar", "/analytics": "analytics", "/intelligence": "intelligence", "/clipper": "clipper", "/editor": "editor", "/profile-review": "review", "/inbox": "inbox", "/auto-replies": "reply", "/approvals": "approvals", "/agent": "posts", "/live": "live", "/link-in-bio": "link", "/accounts": "accounts", "/billing": "billing", "/dashboard/partnerships": "partnerships", "/support": "help", "/settings": "settings", "/": "website" };

export const TOUR: Record<string, string> = { "/home": "home", "/billing": "billing", "/support": "support", "/settings": "settings", "/create": "new-post", "/content": "content", "/calendar": "calendar", "/analytics": "analytics", "/inbox": "inbox", "/approvals": "approvals", "/accounts": "accounts" };

/** Exact route or one of its children: "/create" is active on "/create/bulk", never on "/creator". Query ignored. */
export function isActive(path: string | null, href: string) {
  if (!path) return false;
  const h = href.split("?")[0]!;
  return path === h || path.startsWith(`${h}/`);
}

/**
 * The phone top bar's title (1105): the section you are in, short enough to sit centred between the logo and the
 * two buttons on a 320px phone. Children use their section's ("/analytics/instagram" is Analytics).
 */
const TITLES: [string, string][] = [
  ["/home", "Home"], ["/create", "Create"], ["/content", "Content"], ["/calendar", "Calendar"], ["/analytics", "Analytics"], ["/intelligence", "Intelligence"], ["/clipper", "Clipper"], ["/editor", "Editor"], ["/profile-review", "Profile Review"],
  ["/inbox", "Inbox"], ["/auto-replies", "Auto-replies"], ["/approvals", "Approvals"], ["/agent", "Agent"], ["/live", "Live"], ["/link-in-bio", "Link in bio"], ["/accounts", "Accounts"], ["/billing", "Billing"], ["/support", "Help"], ["/dashboard", "Partnerships"],
  ["/settings", "Settings"], ["/mascot", "Pip"],
];
export function pageTitle(path: string | null) {
  return TITLES.find(([h]) => isActive(path, h))?.[1] ?? "";
}

export { RAIL_KEY, railScript } from "@/lib/rail";
