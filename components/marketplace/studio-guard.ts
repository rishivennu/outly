import "server-only";
import { notFound, redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { studioSeller } from "@/lib/marketplace/views";

/** R1597 the inner sell pages: the owner only, and only once they have a seller profile (else back to /sell). */
export async function sellPage() {
  const user = (await getCurrentUser())!;
  if (user.actor) redirect("/home");
  const st = await studioSeller(user);
  if (!st.seller) {
    if (!st.gate.onboarding && !st.gate.storefront) notFound();
    redirect("/sell");
  }
  return { ...st, seller: st.seller };
}
