"use client";
import { useState } from "react";
import { useToast } from "@/components/shared/Toast";
import { PlatformOrb } from "@/components/shared/PlatformIcon";
import { adminApi } from "@/lib/client/admin-api";
import { CREDENTIAL_PLATFORMS, PLATFORM_META, type CredentialPlatform } from "@/lib/domain";
import { Card, CardTitle } from "./ui";
import { SwitchRow } from "./Switch";

export type CredentialSwitchState = Record<CredentialPlatform, boolean>;

const HINT = (name: string) =>
  `On: creators see ${name} in Accounts and connect it with a form, and it appears on the public site. Off again hides it everywhere, but accounts already connected keep posting.`;

/**
 * R1426/R1427: Bluesky and Telegram need no app keys, so instead of a key card each has a switch. Off until an admin
 * turns it on. While off, a super admin can still connect it on their own studio to try it on a real account.
 */
export function CredentialPlatformSwitches({ initial }: { initial: CredentialSwitchState }) {
  const toast = useToast();
  const [on, setOn] = useState(initial);
  const [busy, setBusy] = useState<CredentialPlatform | null>(null);

  async function flip(p: CredentialPlatform, v: boolean) {
    const prev = on;
    const name = PLATFORM_META[p].name;
    setOn({ ...on, [p]: v });
    setBusy(p);
    try {
      await adminApi("/api/admin/platforms", { method: "PUT", json: { platform: p, on: v } });
      toast(v ? `${name} is on. Creators can connect it from Accounts.` : `${name} is off. It's hidden from creators and the public site; connected accounts keep posting.`);
    } catch (e) {
      setOn(prev);
      toast((e as Error).message, "error");
    } finally {
      setBusy(null);
    }
  }

  return (
    <Card>
      <CardTitle hint="These connect with a form, so there are no keys to paste. Each switch saves at once.">Bluesky and Telegram</CardTitle>
      <ul className="divide-y divide-border/60">
        {CREDENTIAL_PLATFORMS.map((p) => (
          <li key={p} className="flex items-center gap-3">
            <PlatformOrb platform={p} size={32} />
            <div className="min-w-0 flex-1">
              <SwitchRow label={PLATFORM_META[p].name} hint={HINT(PLATFORM_META[p].name)} on={on[p]} disabled={busy === p} onChange={(v) => void flip(p, v)} />
            </div>
          </li>
        ))}
      </ul>
    </Card>
  );
}
