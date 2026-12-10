import type { Metadata } from "next";
import { AgentPage } from "@/components/agentpage/AgentPage";
import { JsonLd } from "@/components/blog/JsonLd";
import { AGENT_FAQ, AGENT_PAGE } from "@/lib/marketing/agent-page";
import { breadcrumbJsonLd, faqJsonLd, webPageJsonLd } from "@/lib/marketing/jsonld";
import { pageMeta } from "@/lib/marketing/meta";
import { siteUrl } from "@/lib/site-url";

// R1450: the public page about Outlly Agent. The agent itself is the signed-in /agent; this page shows what it does
// with a guided demo on sample data, and says plainly what waits for approval and what is not built yet.
export const metadata: Metadata = pageMeta({
  title: AGENT_PAGE.title,
  description: AGENT_PAGE.description,
  path: AGENT_PAGE.path,
  keywords: AGENT_PAGE.keywords,
  modified: AGENT_PAGE.updated,
  absoluteTitle: true,
});

export default function AgentFeaturePage() {
  const base = siteUrl();
  return (
    <>
      <JsonLd data={webPageJsonLd(base, { name: AGENT_PAGE.name, description: AGENT_PAGE.description, path: AGENT_PAGE.path, updated: AGENT_PAGE.updated })} />
      <JsonLd
        data={breadcrumbJsonLd(base, [
          { name: "Features", path: "/features" },
          { name: AGENT_PAGE.name, path: AGENT_PAGE.path },
        ])}
      />
      <JsonLd data={faqJsonLd(AGENT_FAQ.map(({ q, a }) => ({ q, a })))} />
      <AgentPage />
    </>
  );
}
