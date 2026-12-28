import type { Metadata } from "next";
import { Suspense } from "react";

import { ButtonLink, PageHead, Placeholder } from "@/components/ui";
import { JobBoard } from "@/jobs/job-board";

export const metadata: Metadata = { title: "Jobs" };

export default function Page() {
  return (
    <div className="container-page">
      <PageHead title="Jobs" action={<ButtonLink href="/jobs/new">Post a task</ButtonLink>}>
        Every task on this market, newest first, with the state that the contracts report.
      </PageHead>
      <Suspense fallback={<Placeholder className="h-96" />}>
        <JobBoard />
      </Suspense>
    </div>
  );
}
