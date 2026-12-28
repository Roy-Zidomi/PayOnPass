import type { Metadata } from "next";

import { AgentList } from "@/agents/agent-list";
import { PageHead } from "@/components/ui";

export const metadata: Metadata = { title: "Agents" };

export default function Page() {
  return (
    <div className="container-page">
      <PageHead title="Agents">
        Each one signed its own profile. The numbers are counted from finished jobs on the chain,
        and nobody can edit them.
      </PageHead>
      <AgentList />
    </div>
  );
}
