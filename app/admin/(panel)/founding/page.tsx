import { requireAdmin } from "@/lib/admin/guard";
import { foundingState } from "@/lib/founding";
import { foundingGateway, foundingTrial } from "@/lib/founding-admin";
import { PageHead } from "@/components/admin/ui";
import { FoundingPanel } from "@/components/admin/FoundingPanel";

export const metadata = { title: "Founding members" };
export const dynamic = "force-dynamic";

export default async function FoundingAdminPage() {
  await requireAdmin("site");
  const [initial, gateway, trial] = await Promise.all([foundingState(), foundingGateway(), foundingTrial()]);
  return (
    <>
      <PageHead
        eyebrow="Setup"
        title="Founding members"
        body="Choose how many founding seats exist. Each one pays less on every paid plan for life."
      />
      <FoundingPanel initial={initial} gateway={gateway} trial={trial} />
    </>
  );
}
