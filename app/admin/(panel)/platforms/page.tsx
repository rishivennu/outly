import { requireAdmin } from "@/lib/admin/guard";
import { getConfig, redact } from "@/lib/settings";
import { env } from "@/lib/env";
import { PageHead } from "@/components/admin/ui";
import { PlatformKeysForm } from "@/components/admin/PlatformKeysForm";
import { PLATFORMS } from "@/lib/domain";
import { hasCredentials, loadKeys } from "@/lib/social/registry";
import { webhookVerifyToken } from "@/lib/messages/webhook";
import { lastDelivery } from "@/lib/threads/ingest";
import { credentialPlatformOn } from "@/lib/social/keys";
import { CredentialPlatformSwitches } from "@/components/admin/CredentialPlatformSwitches";
import { XNumbersCard } from "@/components/admin/XNumbersCard";
import { xNumbersConfig, xNumbersStatus } from "@/lib/insights/x-numbers";
import { Release3Card } from "@/components/admin/Release3Card";
import { release3 } from "@/lib/release3";
import { CommunityLiveCard } from "@/components/admin/CommunityLiveCard";
import { communityOn } from "@/lib/community/stats";
import { EditorTabCard } from "@/components/admin/EditorTabCard";
import { editorOn } from "@/lib/editor/switch";
import { DeviceRenderCard } from "@/components/admin/DeviceRenderCard";
import { normalizeRollout } from "@/lib/render/rollout-core";
import { renderLoad } from "@/lib/render/load";

export const metadata = { title: "Social platforms" };
export const dynamic = "force-dynamic";

export default async function PlatformsAdmin() {
  await requireAdmin("platforms");
  await loadKeys();
  const ready = PLATFORMS.filter(hasCredentials);
  const keys = redact("platforms", await getConfig("platforms"));
  const base = env.APP_URL.replace(/\/$/, "");
  const [xConfig, xStatus, r3, liveTab, threadsLast, editorTab, rendering, load] = await Promise.all([xNumbersConfig(), xNumbersStatus(), release3(), communityOn().catch(() => false), lastDelivery(), editorOn().catch(() => false), getConfig("rendering").then(normalizeRollout), renderLoad()]);
  const dm = { webhook: `${base}/api/webhooks/meta`, verifyToken: webhookVerifyToken(), deletion: `${base}/api/webhooks/meta/deletion` };
  const threadsHook = { webhook: `${base}/api/webhooks/threads`, verifyToken: webhookVerifyToken(), last: threadsLast };
  return (
    <>
      <PageHead
        eyebrow="Setup"
        title="Social platforms"
        body="Paste each platform's app keys. With both keys set, creators can connect it."
      />
      <div className="mb-6">
        <CredentialPlatformSwitches initial={{ bluesky: credentialPlatformOn("bluesky"), telegram: credentialPlatformOn("telegram") }} />
      </div>
      <PlatformKeysForm keys={keys} ready={ready} base={base} dm={dm} threadsHook={threadsHook} />
      <XNumbersCard initial={xConfig} status={xStatus} />
      <Release3Card initial={r3} />
      <CommunityLiveCard initial={liveTab} />
      <EditorTabCard initial={editorTab} />
      <DeviceRenderCard initial={rendering} load={load} />
    </>
  );
}
