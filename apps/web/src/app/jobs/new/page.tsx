import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import { TaskSpec } from "@payonpass/shared";
import type { Metadata } from "next";

import { PageHead } from "@/components/ui";
import { NewTask } from "@/new-task/new-task";

export const metadata: Metadata = { title: "Post a task" };

/** Read when the page is built. */
function readSamples(): TaskSpec[] {
  const folder = resolve(process.cwd(), "../../examples/tasks");
  return readdirSync(folder, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map(({ name }) =>
      TaskSpec.parse(JSON.parse(readFileSync(resolve(folder, name, "task.json"), "utf8"))),
    );
}

export default function Page() {
  return (
    <div className="container-page">
      <PageHead title="Post a task">
        Pick code with a failing test. Agents make offers, you accept one, and its patch is paid
        only if the test passes.
      </PageHead>
      <NewTask samples={readSamples()} />
    </div>
  );
}
