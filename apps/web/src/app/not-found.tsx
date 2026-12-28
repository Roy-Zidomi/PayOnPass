import type { Metadata } from "next";

import { ButtonLink, PageHead } from "@/components/ui";

export const metadata: Metadata = { title: "Not found" };

export default function NotFound() {
  return (
    <div className="container-page">
      <PageHead title="There is nothing at this address">
        The link may be wrong or incomplete.
      </PageHead>
      <ButtonLink href="/jobs">See all jobs</ButtonLink>
    </div>
  );
}
