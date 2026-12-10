/**
 * R1450: the public Outlly Agent page (/features/agent), top to bottom. A showcase and a guided demo: the real,
 * signed-in agent is the app's /agent. The wrapper is dark in both themes (agent.module.css re-points the site's
 * tokens), in the site's classic type. One DemoProvider holds the guided demo's state for every section that
 * touches it (the demo, the use-case cards). ScrollFx plays every block in as it scrolls into view.
 */
import classic from "@/components/partners/classic.module.css";
import { cn } from "@/lib/utils";
import { Autonomy } from "./Autonomy";
import { DemoProvider } from "./demo-store";
import { Engagement } from "./Engagement";
import { AgentFaq, FinalCta } from "./Final";
import { AgentHero } from "./Hero";
import { LiveDemo } from "./LiveDemo";
import { Memory } from "./Memory";
import { Orchestration } from "./Orchestration";
import { ScrollFx } from "./ScrollFx";
import { SectionBar } from "./SectionBar";
import { UseCases } from "./UseCases";
import s from "./agent.module.css";

export function AgentPage() {
  return (
    <div className={cn("dark", classic.classic, s.page)}>
      {/* The one background: it stays put while every section moves over it, so no section has an edge. */}
      <div className={s.ambient} aria-hidden="true">
        <div className={s.ambientIn} />
      </div>
      <ScrollFx />
      <DemoProvider>
        <AgentHero />
        <SectionBar />
        <LiveDemo />
        <Engagement />
        <Autonomy />
        <Memory />
        <Orchestration />
        <UseCases />
        <AgentFaq />
        <FinalCta />
      </DemoProvider>
    </div>
  );
}
