import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { JobPage } from "@/jobs/job-page";

export async function generateMetadata({ params }: PageProps<"/jobs/[id]">): Promise<Metadata> {
  return { title: `Job ${(await params).id}` };
}

export default async function Page({ params }: PageProps<"/jobs/[id]">) {
  const { id } = await params;
  if (!/^[1-9][0-9]{0,17}$/.test(id)) notFound();
  return <JobPage jobId={id} />;
}
