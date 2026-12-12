import Link from "next/link";
import { notFound } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { ownAppReview, ownsReview, reviewEligibility } from "@/lib/marketing/app-reviews";
import { AppReviewForm } from "@/components/settings/AppReviewForm";

export const metadata = { title: "Review Outlly" };

export default async function AppReviewPage() {
  const user = await getCurrentUser();
  if (!user || !ownsReview(user)) notFound();
  const [initial, blocked] = await Promise.all([ownAppReview(user.id), reviewEligibility(user)]);
  return (
    <div className="page-frame pb-16 pt-6 sm:pt-10">
      <div className="max-w-2xl">
        <Link href="/settings?tab=profile" className="inline-flex min-h-11 items-center text-sm font-semibold underline-offset-4 hover:underline">Back to Settings</Link>
        <h1 className="display mb-6 mt-2 text-3xl sm:text-4xl">Review Outlly</h1>
        <AppReviewForm initial={initial} blocked={blocked} />
      </div>
    </div>
  );
}
