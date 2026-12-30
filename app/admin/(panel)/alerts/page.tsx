import { requireAdmin } from "@/lib/admin/guard";
import { adminAlertState } from "@/lib/admin/notify";
import { vapidKeys } from "@/lib/push/vapid";
import { PageHead } from "@/components/admin/ui";
import { AlertsPanel } from "@/components/admin/alerts/AlertsPanel";

export const metadata = { title: "Alerts" };
export const dynamic = "force-dynamic";

/** R1623: every admin's own alerts: which devices get them, whether they really arrive, and what is worth a push. */
export default async function AdminAlertsPage() {
  const admin = await requireAdmin("overview");
  const [state, keys] = await Promise.all([adminAlertState(admin), vapidKeys()]);
  return (
    <>
      <PageHead eyebrow="Run" title="Alerts" body="What reaches your own phone and computer, and proof that it did." />
      <AlertsPanel initial={{ publicKey: keys.publicKey, ...state }} name={admin.name.split(" ")[0]} />
    </>
  );
}
