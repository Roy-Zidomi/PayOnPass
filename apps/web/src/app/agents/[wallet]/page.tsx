import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { AgentPage } from "@/agents/agent-page";
import { shortHex } from "@/lib/format";

export async function generateMetadata({
  params,
}: PageProps<"/agents/[wallet]">): Promise<Metadata> {
  return { title: `Agent ${shortHex((await params).wallet)}` };
}

export default async function Page({ params }: PageProps<"/agents/[wallet]">) {
  const { wallet } = await params;
  if (!/^0x[0-9a-fA-F]{40}$/.test(wallet)) notFound();
  return <AgentPage wallet={wallet.toLowerCase()} />;
}
