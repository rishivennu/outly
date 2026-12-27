import type { Metadata } from "next";
import { PageHead, Shell } from "@/components/marketing/bits";
import { RecoverForm } from "@/components/store/RecoverForm";
import { pageMeta } from "@/lib/marketing/meta";

/* R1594 lost the email or the link expired: fresh download links go to the inbox that bought, never to the screen. */

export const metadata: Metadata = pageMeta({
  title: "Find my purchase",
  description: "Get a fresh download link for a PDF you bought from the Outlly Store.",
  path: "/store/recover",
  image: "/og/store/index.png",
  index: false,
});

export default function RecoverPage() {
  return (
    <section className="py-12 sm:py-20">
      <Shell>
        <PageHead title="Find my purchase" lead="Enter the email you bought with. If it has purchases, we send a fresh download link for each one to that inbox." />
        <div className="mt-10">
          <RecoverForm />
        </div>
      </Shell>
    </section>
  );
}
