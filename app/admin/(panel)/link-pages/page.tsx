import { requireAdmin } from "@/lib/admin/guard";
import { adminLinkPages } from "@/lib/bio";
import { adminShortLinks } from "@/lib/short-links";
import { Empty, PageHead, Pill, Table, fmtDate } from "@/components/admin/ui";
import { PageSwitch } from "@/components/admin/link-pages/PageSwitch";
import { ShortSwitch } from "@/components/admin/link-pages/ShortSwitch";

export const dynamic = "force-dynamic";

const hostOf = (url: string) => {
  try {
    return new URL(url).hostname;
  } catch {
    return url.slice(0, 40);
  }
};
export const metadata = { title: "Link pages" };

/** R1457: every creator link-in-bio page that went live, with its numbers, and a way to turn one off. R1458: and the newest tracked short links, the same way. */
export default async function LinkPagesAdmin(props: { searchParams: Promise<{ q?: string }> }) {
  await requireAdmin("users");
  const q = (await props.searchParams).q?.trim().slice(0, 120) || undefined;
  const [rows, shorts] = await Promise.all([adminLinkPages(q), adminShortLinks(q)]);
  return (
    <>
      <PageHead title="Link pages" body="Creators' public /@handle pages. Turn one off if its links are abuse; the creator sees your note." />
      {rows.length === 0 ? (
        <Empty title={q ? `No page matches "${q}"` : "No link pages yet"} body="A page shows here once its creator turns it on." />
      ) : (
        <Table label="Link pages" head={["Page", "Owner", "Status", "Buttons", "Views", "Taps", ""]}>
          {rows.map((r) => (
            <tr key={r.userId}>
              <td className="whitespace-nowrap">{r.handle ? <a href={`/@${r.handle}`} target="_blank" rel="noopener" className="font-medium underline-offset-4 hover:underline">{r.at}</a> : <span className="text-muted-foreground">No handle</span>}</td>
              <td><span className="block font-medium">{r.name}</span><span className="block text-[12px] text-muted-foreground">{r.email}</span></td>
              <td className="min-w-[10rem]">
                {r.blockedAt ? <Pill tone="bad">Turned off</Pill> : r.suspended ? <Pill tone="warn">Account on hold</Pill> : r.publishedAt ? <Pill tone="ok">Live</Pill> : <Pill>Off by creator</Pill>}
                {r.blockedAt && <span className="mt-1 block text-[11.5px] text-muted-foreground">{fmtDate(r.blockedAt)}{r.blockedBy ? ` by ${r.blockedBy}` : ""}{r.blockedNote ? `: ${r.blockedNote}` : ""}</span>}
              </td>
              <td className="min-w-[14rem] text-[12.5px]">
                {r.links.length === 0 ? <span className="text-muted-foreground">None</span> : (
                  <ul className="space-y-0.5">
                    {r.links.slice(0, 5).map((l) => (
                      <li key={l.id} className="max-w-[22rem] truncate" title={l.url}>{l.label} <span className="text-muted-foreground">{hostOf(l.url)}</span>{!l.enabled && <span className="text-muted-foreground"> (hidden)</span>}</li>
                    ))}
                    {r.links.length > 5 && <li className="text-muted-foreground">and {r.links.length - 5} more</li>}
                  </ul>
                )}
              </td>
              <td className="tabular">{r.views.toLocaleString("en-IN")}</td>
              <td className="tabular">{r.taps.toLocaleString("en-IN")}</td>
              <td><PageSwitch userId={r.userId} handle={r.handle} off={!!r.blockedAt} /></td>
            </tr>
          ))}
        </Table>
      )}
      <h2 id="short-links" className="mt-10 text-[15px] font-semibold">Short links</h2>
      <p className="mt-1 text-[13px] text-muted-foreground">Tracked outlly.com/l/ links, newest first. Turned off, a tap goes to the home page.</p>
      {shorts.length === 0 ? (
        <Empty title={q ? `No short link matches "${q}"` : "No short links yet"} body="A link shows here once a creator makes one." />
      ) : (
        <Table label="Short links" head={["Link", "Goes to", "Owner", "Status", "Taps", "Made", ""]}>
          {shorts.map((s) => (
            <tr key={s.id}>
              <td className="whitespace-nowrap font-medium">/l/{s.code}</td>
              <td className="max-w-[22rem] truncate text-[12.5px]" title={s.url}>{s.label ? `${s.label} ` : ""}<span className="text-muted-foreground">{hostOf(s.url)}</span></td>
              <td><span className="block font-medium">{s.user.name}</span><span className="block text-[12px] text-muted-foreground">{s.user.email}</span></td>
              <td className="min-w-[10rem]">
                {s.blockedAt ? <Pill tone="bad">Turned off</Pill> : s.suspended ? <Pill tone="warn">Account on hold</Pill> : s.enabled ? <Pill tone="ok">Live</Pill> : <Pill>Off by creator</Pill>}
                {s.blockedAt && <span className="mt-1 block text-[11.5px] text-muted-foreground">{fmtDate(s.blockedAt)}{s.blockedBy ? ` by ${s.blockedBy}` : ""}{s.blockedNote ? `: ${s.blockedNote}` : ""}</span>}
              </td>
              <td className="tabular">{s.clicks.toLocaleString("en-IN")}</td>
              <td className="whitespace-nowrap text-[12.5px]">{fmtDate(s.createdAt)}</td>
              <td><ShortSwitch id={s.id} code={s.code} off={!!s.blockedAt} /></td>
            </tr>
          ))}
        </Table>
      )}
    </>
  );
}
