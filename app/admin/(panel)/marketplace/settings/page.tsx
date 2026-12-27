import { requireAdmin } from "@/lib/admin/guard";
import { mpPerms } from "@/lib/marketplace/moderation";
import { mpSettingsView } from "@/lib/marketplace/views";
import { PageHead } from "@/components/admin/ui";
import { AdminNav } from "@/components/marketplace/AdminNav";
import { MpSettings } from "@/components/marketplace/MpSettings";

export const metadata = { title: "Marketplace settings", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

export default async function MpSettingsPage() {
  const admin = await requireAdmin("store");
  const view = await mpSettingsView();
  return (
    <>
      <PageHead eyebrow="Marketplace" title="Settings" body="Every switch starts off. Live checkout is refused unless transfers are on and Route has passed a check." />
      <AdminNav current="/settings" />
      <MpSettings initial={view} canSave={mpPerms(admin.role).settings} />
    </>
  );
}
