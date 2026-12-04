"use client";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { motion } from "framer-motion";
import { FaceArt, OrbAvatar } from "@/components/brand/OrbAvatar";
import { useToast } from "@/components/shared/Toast";
import { useUser } from "@/components/shell/UserContext";
import { FACE_CHANGE, FACE_COUNT, FACE_LICENCE_URL, FACE_SOURCE_URL, avatarNote, describeAvatar, faceValue, resolveAvatar, type ResolvedAvatar } from "@/lib/avatar";
import { api, ApiError } from "@/lib/client/api";
import { cn } from "@/lib/utils";

const FACES = Array.from({ length: FACE_COUNT }, (_, i) => i + 1);

/**
 * Pick one of the 40 faces (R1377). One native radio group, so arrow keys move between faces and
 * screen readers announce the position. Saves the moment you choose. A photo or an orb saved earlier
 * keeps showing until a face is picked; neither can be chosen here.
 *
 * Saves run one at a time and the newest pick wins, so arrowing quickly through the faces can never
 * leave an older pick saved. The radios stay enabled while saving: disabling the focused one would
 * drop keyboard focus in the middle of the group.
 */
export function AvatarPicker() {
  const user = useUser();
  const router = useRouter();
  const toast = useToast();
  const [now, setNow] = useState<ResolvedAvatar>(() => resolveAvatar(user.avatar, user.email));
  const [saving, setSaving] = useState(false);
  const confirmed = useRef<ResolvedAvatar>(now); // what the server last agreed to
  const wanted = useRef<number | null>(null); // the newest pick still to be saved
  const busy = useRef(false);
  const face = "face" in now ? now.face : null;

  // A photo added from the profile card on this page, or a pick made on another device, shows here too.
  useEffect(() => {
    if (busy.current) return;
    const fresh = resolveAvatar(user.avatar, user.email);
    confirmed.current = fresh;
    setNow(fresh);
  }, [user.avatar, user.email]);

  const choose = async (pick: number) => {
    setNow({ face: pick });
    wanted.current = pick;
    if (busy.current) return; // the save in flight sends this pick when it comes back
    busy.current = true;
    setSaving(true);
    try {
      while (wanted.current !== null) {
        const next = wanted.current;
        wanted.current = null;
        await api("/api/settings/profile", { method: "PATCH", json: { avatar: faceValue(next) } });
        confirmed.current = { face: next };
      }
      router.refresh();
    } catch (err) {
      wanted.current = null;
      setNow(confirmed.current);
      toast(err instanceof ApiError ? err.message : "Something got in the way.", "error");
    } finally {
      busy.current = false;
      setSaving(false);
    }
  };
  const what = describeAvatar(now);

  return (
    <motion.section initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.03 }} className="glass rounded-[32px] p-6 sm:p-8" aria-labelledby="av-h" aria-busy={saving}>
      <div className="flex flex-wrap items-center gap-5">
        {face !== null ? (
          <FaceArt face={face} size={88} label={`Your avatar: ${what}`} className="av-preview" />
        ) : (
          <OrbAvatar avatar={user.avatar} seed={user.email} size={88} label={`Your avatar: ${what}`} className="av-preview" />
        )}
        <div className="min-w-0 flex-1">
          <h2 id="av-h" className="text-2xl font-semibold tracking-tight">Avatar</h2>
          <p className="mt-1 max-w-md text-sm text-muted-foreground">{avatarNote(now)}</p>
          <p className="mt-1 text-sm font-medium" aria-live="polite">{saving ? "Saving" : what}</p>
        </div>
      </div>

      <fieldset className="mt-6">
        <legend className="eyebrow mb-3">Face</legend>
        <div className="av-grid">
          {FACES.map((n) => (
            <label key={n} className="av-opt relative block cursor-pointer">
              <input type="radio" name="av-face" value={n} checked={face === n} onChange={() => choose(n)} className="peer sr-only" />
              <span className={cn("av-swatch block aspect-square w-full rounded-full transition-transform", face === n && "av-on")} aria-hidden>
                <FaceArt face={n} size={64} fill lazy />
              </span>
              <span className="sr-only">Face {n}</span>
            </label>
          ))}
        </div>
      </fieldset>

      <p className="mt-5 text-[13px] text-muted-foreground">
        Avatars by{" "}
        <a href={FACE_SOURCE_URL} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2 hover:text-foreground">AppLaunchpad</a>,{" "}
        <a href={FACE_LICENCE_URL} target="_blank" rel="license noopener noreferrer" className="underline underline-offset-2 hover:text-foreground">CC BY 4.0</a>. {FACE_CHANGE}
      </p>
    </motion.section>
  );
}
