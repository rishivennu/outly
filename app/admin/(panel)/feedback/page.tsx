import Link from "next/link";
import { requireAdmin } from "@/lib/admin/guard";
import { feedbackList, feedbackSummary } from "@/lib/feedback";
import { FEEDBACK_RATINGS, ratingLabel, tagLabel } from "@/lib/feedback-core";
import { Card, CardTitle, Empty, MetricGrid, PageHead, Pill, Table, ago } from "@/components/admin/ui";
import { AdminKpi } from "@/components/admin/motion/AdminKpi";
import { FilterChips } from "@/components/admin/SearchBox";
import { Pagination } from "@/components/admin/Pagination";
import { FeedbackBars } from "@/components/admin/feedback/FeedbackBars";

export const metadata = { title: "Feedback" };
export const dynamic = "force-dynamic";

const PER = 25;
const ist = (d: string) => new Date(d).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" });
const num = (n: number) => n.toLocaleString("en-IN");

type SP = { r?: string; page?: string };

/**
 * R1475: the private day-1 feedback (one answer per account, asked a day after signing up). Staff only: these
 * ratings are never shown on the site or quoted (docs/feature-inventory.md).
 */
export default async function FeedbackAdminPage(props: { searchParams: Promise<SP> }) {
  await requireAdmin("tickets");
  const sp = await props.searchParams;
  const r = Number.parseInt(sp.r ?? "", 10);
  const rating = r >= 1 && r <= 5 ? r : null;
  const page = Math.max(1, Number.parseInt(sp.page ?? "1", 10) || 1);
  const [sum, list] = await Promise.all([feedbackSummary(), feedbackList({ rating, page, per: PER })]);
  const happy = sum.ratings.filter((x) => x.rating >= 4).reduce((t, x) => t + x.count, 0);
  const unhappy = sum.ratings.filter((x) => x.rating <= 2).reduce((t, x) => t + x.count, 0);
  const share = (n: number) => (sum.total ? `${Math.round((n / sum.total) * 100)}%` : "0%");

  return (
    <>
      <PageHead eyebrow="Support" title="Feedback" body="What people said a day after signing up. Private: never shown on the site or quoted." />

      <MetricGrid className="mb-4">
        <AdminKpi i={0} label="Answers" value={num(sum.total)} hint="One answer per account. A second send from the same account updates the first." />
        <AdminKpi i={1} label="Average rating" value={sum.average === null ? "-" : `${sum.average.toFixed(1)} / 5`} sub={sum.total ? `from ${num(sum.total)} ${sum.total === 1 ? "answer" : "answers"}` : "No answers yet"} />
        <AdminKpi i={2} label="Good or great" value={share(happy)} sub={`${num(happy)} rated 4 or 5`} />
        <AdminKpi i={3} label="Poor or very poor" value={share(unhappy)} sub={`${num(unhappy)} rated 1 or 2`} />
      </MetricGrid>

      <div className="mb-4 grid gap-4 lg:grid-cols-2">
        <Card aria-labelledby="fb-spread">
          <CardTitle hint="How many answers gave each rating.">
            <span id="fb-spread">Ratings</span>
          </CardTitle>
          <FeedbackBars label="Answers by rating" rows={[...sum.ratings].reverse().map((x) => ({ key: String(x.rating), label: `${x.rating} ${x.label}`, count: x.count }))} />
        </Card>
        <Card aria-labelledby="fb-topics">
          <CardTitle hint="How many answers picked each topic. One answer can pick several.">
            <span id="fb-topics">Topics</span>
          </CardTitle>
          <FeedbackBars label="Answers by topic" rows={sum.tags.map((t) => ({ key: t.id, label: t.label, count: t.count }))} />
        </Card>
      </div>

      <Card aria-labelledby="fb-list">
        <CardTitle hint={rating ? `${num(list.total)} rated ${rating}. Times are India time.` : `${num(sum.total)} in total, newest first. Times are India time.`}>
          <span id="fb-list">Answers</span>
        </CardTitle>
        <div className="mb-4">
          <FilterChips
            param="r"
            label="Filter by rating"
            current={rating ? String(rating) : ""}
            options={[{ value: "", label: "All" }, ...[...FEEDBACK_RATINGS].reverse().map((x) => ({ value: String(x.value), label: `${x.value} ${x.label}` }))]}
          />
        </div>
        {list.rows.length === 0 ? (
          sum.total === 0 ? (
            <Empty title="No feedback yet" body="People are asked once, a day after they sign up. Their answers show up here." />
          ) : (
            <Empty title="No answers with this rating" body="Pick another rating or show all." />
          )
        ) : (
          <Table label="Feedback answers" head={["Date", "Person", "Plan", "Rating", "Topics", "Comment"]} minWidth={860}>
            {list.rows.map((x) => (
              <tr key={x.id}>
                <td className="whitespace-nowrap">
                  <time dateTime={x.createdAt} className="block">{ist(x.createdAt)}</time>
                  <span className="text-[12px] text-muted-foreground">{ago(x.createdAt)}</span>
                </td>
                <td className="max-w-[220px]">
                  <Link href={`/admin/users?q=${encodeURIComponent(x.user.email)}`} className="block truncate font-medium hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" title={x.user.email}>
                    {x.user.name || x.user.email}
                  </Link>
                  <span className="block truncate text-[12px] text-muted-foreground">{x.user.email}</span>
                </td>
                <td className="text-muted-foreground">{x.planSlug || "-"}</td>
                <td className="whitespace-nowrap">
                  <Pill tone={x.rating >= 4 ? "ok" : x.rating <= 2 ? "bad" : "muted"}>{`${x.rating} ${ratingLabel(x.rating)}`}</Pill>
                </td>
                <td className="text-muted-foreground">{x.tags.length ? x.tags.map(tagLabel).join(", ") : "-"}</td>
                <td className="min-w-[220px] max-w-[360px] whitespace-pre-wrap break-words">{x.comment || <span className="text-muted-foreground">-</span>}</td>
              </tr>
            ))}
          </Table>
        )}
        <Pagination total={list.total} page={list.page} limit={list.per} label="Feedback pages" />
      </Card>
    </>
  );
}
