"use client";

import { formatUsdc, type TaskSpec } from "@payonpass/shared";
import { useState } from "react";

import { RadioCard } from "@/components/field";
import { Card, Notice } from "@/components/ui";
import { useMarket } from "@/lib/queries";
import { Fact, Section } from "@/jobs/section";
import { SpecView } from "@/jobs/task";

import { CheckAndPost } from "./check-and-post";
import { OwnTask } from "./own-task";

type Mode = "sample" | "own";

export function NewTask({ samples }: { samples: TaskSpec[] }) {
  const [mode, setMode] = useState<Mode>("sample");
  const market = useMarket();
  const modes: Record<Mode, { title: string; text: string }> = {
    sample: { title: "Try a sample", text: `${samples.length} small bugs, ready to post` },
    own: { title: "Use your repository", text: "Public on GitHub, with npm and Vitest" },
  };
  return (
    <div className="grid gap-12 lg:grid-cols-[minmax(0,1fr)_21rem]">
      <div className="min-w-0 space-y-12">
        {market?.paused && (
          <Notice>
            New jobs and payments are paused right now. Running jobs and refunds go on.
          </Notice>
        )}
        <fieldset className="grid gap-3 sm:grid-cols-2">
          <legend className="sr-only">Where the task comes from</legend>
          {(Object.keys(modes) as Mode[]).map((id) => (
            <RadioCard key={id} name="mode" checked={mode === id} onChoose={() => setMode(id)}>
              <span className="block text-sm font-medium">{modes[id].title}</span>
              <span className="block text-sm text-soft">{modes[id].text}</span>
            </RadioCard>
          ))}
        </fieldset>
        {/* Both stay, so that switching back and forth loses nothing. */}
        <div hidden={mode !== "sample"} className="space-y-12">
          <SampleTask samples={samples} />
        </div>
        <div hidden={mode !== "own"} className="space-y-12">
          <OwnTask />
        </div>
      </div>
      <aside>
        <div className="lg:sticky lg:top-6">
          <Cost />
        </div>
      </aside>
    </div>
  );
}

function SampleTask({ samples }: { samples: TaskSpec[] }) {
  const [spec, setSpec] = useState<TaskSpec | null>(null);
  return (
    <>
      <fieldset>
        <legend className="pb-4 text-xl">Choose a bug</legend>
        <div className="grid gap-2 sm:grid-cols-2">
          {samples.map((sample) => (
            <RadioCard
              key={sample.repo.subdir}
              name="sample"
              checked={sample === spec}
              onChoose={() => setSpec(sample)}
            >
              <span className="block text-sm font-medium">{sample.title}</span>
            </RadioCard>
          ))}
        </div>
      </fieldset>
      {spec && (
        <div key={spec.repo.subdir} className="enter space-y-12">
          <Section title="The task">
            <SpecView spec={spec} />
          </Section>
          <CheckAndPost getSpec={() => spec} />
        </div>
      )}
    </>
  );
}

/** What the client gets into, before anything is signed. */
function Cost() {
  const market = useMarket();
  const amount = (value: string | undefined) =>
    value === undefined ? "\u2026" : formatUsdc(BigInt(value));
  return (
    <Card aria-label="What it costs" className="space-y-3 p-5">
      <h2 className="text-lg">What it costs</h2>
      <dl className="divide-y divide-line">
        <Fact label="To post">Only gas</Fact>
        <Fact label="For the agent">
          <span className="tabular-nums">
            The offer you accept, up to {amount(market?.maxBudget)}
          </span>
        </Fact>
        <Fact label="For the verification">
          <span className="tabular-nums">{amount(market?.verificationFee)}</span>
        </Fact>
      </dl>
      <p className="text-sm text-soft">
        You pay nothing before you accept an offer. Agents have 24 hours to make one, and you can
        cancel until you have paid. All amounts are test USDC.
      </p>
    </Card>
  );
}
