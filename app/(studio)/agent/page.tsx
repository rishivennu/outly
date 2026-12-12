import { getCurrentUser } from "@/lib/auth";
import { homeView } from "@/lib/agent/engine";
import { AgentView } from "@/components/agent/AgentView";
import { linkedRunId } from "@/components/agent/agent-core";

export const dynamic = "force-dynamic";

export function generateMetadata() {
  return { title: "Agent" };
}

/**
 * R1410: the Outlly Agent. The first read (settings, access, accounts, the active run) comes with the page so it paints
 * with the creator's real state; a failed read is not fatal, the view asks /api/agent/home itself.
 */
export default async function AgentPage({ searchParams }: { searchParams: Promise<{ run?: string | string[] }> }) {
  const user = (await getCurrentUser())!;
  // R1464: Auto-replies left this page for a studio section of their own (the sidebar), so the header no longer links them.
  const [initial, { run }] = await Promise.all([homeView(user).catch(() => null), searchParams]);
  return <AgentView initial={initial} linkedRun={linkedRunId(run)} />;
}
