"use client";

import { ButtonLink } from "@/components/ui";
import { useJobs } from "@/lib/queries";

/** Leads to the newest job that was paid, where there is the most to see. */
export function SeeAJob() {
  const [job] = useJobs({ status: ["completed"] }, 1).data?.pages[0]?.jobs ?? [];
  return (
    <ButtonLink href={job ? `/jobs/${job.jobId}` : "/jobs"} look="secondary" size="lg">
      See a job
    </ButtonLink>
  );
}
