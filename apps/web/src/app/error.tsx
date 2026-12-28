"use client";

import { Button, PageHead } from "@/components/ui";

export default function ErrorPage({ retry }: { retry: () => void }) {
  return (
    <div className="container-page">
      <PageHead title="This page has a problem">
        It could not be shown. Your money is not affected, because this page only reads it from the
        contracts.
      </PageHead>
      <Button onClick={retry}>Try again</Button>
    </div>
  );
}
