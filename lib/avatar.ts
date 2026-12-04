import { isProfileImg } from "./profile-card-core";

/** A plain boolean (not a type guard), so a non-match keeps the string type for the orb check below. */
const uploadedAvatar = (v: string): boolean => isProfileImg(v, "avatar");

/**
 * Orb avatars (2026-10-15): a soft, glowing sphere in one colour with a bold black face near the top.
 * Stored on User.avatar as "orb:<colour>:<face>". R1377: orbs are no longer offered. A saved orb keeps
 * showing until its owner picks a face (below), and the profile API still accepts orb values because
 * older versions of the Android app send them.
 */
export const ORB_COLORS = [
  { id: "sun", name: "Sun", light: "#fff3c4", base: "#f7cf5c", deep: "#eeb43a" },
  { id: "mint", name: "Mint", light: "#c9f5dc", base: "#5fd394", deep: "#36b56f" },
  { id: "dusk", name: "Dusk", light: "#d5dafc", base: "#8792e6", deep: "#5d68cf" },
  { id: "ember", name: "Ember", light: "#fbc6c2", base: "#e86b67", deep: "#c84646" },
  { id: "peach", name: "Peach", light: "#ffd9bd", base: "#f39a58", deep: "#e07a35" },
  { id: "sky", name: "Sky", light: "#d4ecff", base: "#74c1fa", deep: "#47a5ef" },
  { id: "lilac", name: "Lilac", light: "#f3e8ff", base: "#d4b6f1", deep: "#b48edd" },
  { id: "lagoon", name: "Lagoon", light: "#c6ecf7", base: "#4fb3d8", deep: "#2b8fbb" },
  { id: "rose", name: "Rose", light: "#fdd3ea", base: "#ea78b3", deep: "#d24f93" },
] as const;

/** Faces read as moods, named kindly: people pick these for themselves. */
export const ORB_FACES = [
  { id: "joy", name: "Joy" },
  { id: "cheeky", name: "Cheeky" },
  { id: "calm", name: "Calm" },
  { id: "fierce", name: "Fierce" },
  { id: "focus", name: "Focused" },
  { id: "soft", name: "Soft" },
  { id: "shy", name: "Shy" },
  { id: "starry", name: "Starry" },
  { id: "blush", name: "Blush" },
] as const;

export type OrbColor = (typeof ORB_COLORS)[number]["id"];
export type OrbFace = (typeof ORB_FACES)[number]["id"];
export type Orb = { color: OrbColor; face: OrbFace };

const COLOR_IDS = ORB_COLORS.map((c) => c.id) as string[];
const FACE_IDS = ORB_FACES.map((f) => f.id) as string[];

/** Each colour has a "home" face (the pairing in the reference set), used for defaults. */
const HOME_FACE: Record<OrbColor, OrbFace> = { sun: "joy", mint: "cheeky", dusk: "calm", ember: "fierce", peach: "focus", sky: "soft", lilac: "shy", lagoon: "starry", rose: "blush" };

export const ORB_RE = /^orb:([a-z]+):([a-z]+)$/;

export const orbValue = (o: Orb) => `orb:${o.color}:${o.face}`;

export function isOrbValue(v: unknown): v is string {
  if (typeof v !== "string") return false;
  const m = v.match(ORB_RE);
  return !!m && COLOR_IDS.includes(m[1]) && FACE_IDS.includes(m[2]);
}

/** FNV-1a: tiny, stable on server and browser. */
function hash(s: string) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export function defaultOrb(seed: string): Orb {
  const color = ORB_COLORS[hash(seed.trim().toLowerCase() || "outlly") % ORB_COLORS.length].id;
  return { color, face: HOME_FACE[color] };
}

/**
 * Faces (R1377): 40 illustrated heads, each on its own flat tint. Stored on User.avatar as "face:NN"
 * (01 to 40) and served from /avatars/face-NN.webp. They are the default and the only choice in the
 * picker. The numbers, the default rule and the wording match the Android app (ui/components/OrbAvatar.kt),
 * so a person sees the same face on the site and in the app.
 */
export const FACE_COUNT = 40;
export const FACE_RE = /^face:([0-9]{2})$/;
/** The pack's licence (CC BY 4.0) asks for the maker, the licence and what changed, wherever the faces are offered. */
export const FACE_CHANGE = "Background colour added.";
export const FACE_CREDIT = `Avatars by AppLaunchpad, CC BY 4.0. ${FACE_CHANGE}`;
export const FACE_SOURCE_URL = "https://www.figma.com/community/file/1426690116666851399";
export const FACE_LICENCE_URL = "https://creativecommons.org/licenses/by/4.0/";

const two = (n: number) => String(n).padStart(2, "0");
export const faceValue = (n: number) => `face:${two(n)}`;
export const faceSrc = (n: number) => `/avatars/face-${two(n)}.webp`;

/** The face number in a stored value, or null. Not a type guard, so a non-match keeps the string type. */
export function faceNumber(v: unknown): number | null {
  if (typeof v !== "string") return null;
  const m = v.match(FACE_RE);
  if (!m) return null;
  const n = Number(m[1]);
  return n >= 1 && n <= FACE_COUNT ? n : null;
}

export function isFaceValue(v: unknown): v is string {
  return faceNumber(v) !== null;
}

/** What the profile API accepts for `avatar`: a face, or an orb from an older app. */
export function isAvatarValue(v: unknown): v is string {
  return isFaceValue(v) || isOrbValue(v);
}

/** The same person gets the same face on every screen and device. */
export function defaultFace(seed: string): number {
  return (hash(seed.trim().toLowerCase() || "outlly") % FACE_COUNT) + 1;
}

export type ResolvedAvatar = { photo: string } | { face: number } | { orb: Orb };

/** A photo wins; then a saved face; then a saved orb; otherwise the seed's default face. */
export function resolveAvatar(avatar: string | null | undefined, seed: string): ResolvedAvatar {
  if (avatar && /^https:\/\/[^\s"'<>]+$/i.test(avatar)) return { photo: avatar };
  // 1120: a picture uploaded through the cropper, served from our own origin.
  if (avatar && uploadedAvatar(avatar)) return { photo: avatar };
  const face = faceNumber(avatar);
  if (face) return { face };
  if (isOrbValue(avatar)) {
    const [, color, orbFace] = avatar.match(ORB_RE)!;
    return { orb: { color: color as OrbColor, face: orbFace as OrbFace } };
  }
  return { face: defaultFace(seed) };
}

/** One line for the picker: what is showing now. Same words as the Android app. */
export function describeAvatar(r: ResolvedAvatar): string {
  if ("face" in r) return `Face ${r.face} of ${FACE_COUNT}`;
  return "photo" in r ? "Your photo" : "Your orb";
}

/** The picker's help line. Same words as the Android app. */
export function avatarNote(r: ResolvedAvatar): string {
  const base = "Pick a face. It shows in the sidebar and on your support tickets.";
  if ("photo" in r) return `${base} Choosing one replaces your photo.`;
  if ("orb" in r) return `${base} Choosing one replaces your orb, and the orb can't be picked again.`;
  return base;
}

export const orbColor = (id: OrbColor) => ORB_COLORS.find((c) => c.id === id) ?? ORB_COLORS[0];
