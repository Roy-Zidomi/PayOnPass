"use client";

import { formatUsdc, type JobDetail, type MarketConfig } from "@payonpass/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { Address } from "@/components/address";
import { Bar } from "@/components/bar";
import { Countdown } from "@/components/time";
import { Button, Card, Placeholder, Problem } from "@/components/ui";
import { cancelJob } from "@/lib/chain";
import { describeJob } from "@/lib/job";
import { ledgerOf, punchesOf } from "@/lib/money";
import { useMarket } from "@/lib/queries";

import { RescuePanel } from "./rescue";
import { Fact } from "./section";

/** Where the money is, until when, and what can be done about it. */
export function MoneyPanel({ job, isClient }: { job: JobDetail; isClient: boolean }) {
  const market = useMarket();
  if (!market) return <Placeholder className="h-80" />;
  return (
    <>
      <Card aria-label="Money" className="space-y-4 p-5">
        <Metal job={job} market={market} isClient={isClient} />
        <dl className="divide-y divide-line">
          <Amounts job={job} market={market} />
          <Deadlines job={job} />
          <Fact label="Client">
            <Address value={job.client} />
          </Fact>
          {job.provider && (
            <Fact label="Agent">
              <Address value={job.provider} />
            </Fact>
          )}
        </dl>
        {isClient && job.status === "open" && <Cancel job={job} market={market} />}
      </Card>
      {job.funded && <RescuePanel jobId={job.jobId} />}
    </>
  );
}

function Metal({
  job,
  market,
  isClient,
}: {
  job: JobDetail;
  market: MarketConfig;
  isClient: boolean;
}) {
  const { money } = describeJob(job);
  const { budget, toAgent, toClient } = ledgerOf(job.history);
  if (money === "none") {
    return (
      <p className="grid min-h-24 place-items-center rounded-lg border border-dashed border-line-strong px-6 text-center text-sm text-soft">
        {job.status === "open" ? "Nothing is locked yet" : "No money was ever locked"}
      </p>
    );
  }
  const face = {
    locked: { amount: budget, caption: "Locked in the contract" },
    paid: { amount: toAgent, caption: "Paid to the agent" },
    returned: { amount: toClient, caption: isClient ? "Back with you" : "Back with the client" },
  }[money];
  return <Bar {...face} locked={money === "locked"} punches={punchesOf(job, market.panel)} />;
}

function Amounts({ job, market }: { job: JobDetail; market: MarketConfig }) {
  const ledger = ledgerOf(job.history);
  const open = job.status === "open";
  const usdc = (amount: bigint) => (
    <span className="font-mono tabular-nums">{formatUsdc(amount)}</span>
  );
  const settled = ledger.toAgent + ledger.toVerifiers + ledger.toClient > 0n;
  return (
    <>
      {(job.price || open) && (
        <Fact label="Budget">
          {job.price ? usdc(BigInt(job.price)) : "Set by the accepted offer"}
        </Fact>
      )}
      {(open || ledger.prepaid > 0n) && (
        <Fact
          label={market.panel.length === 1 ? "Verification" : `${market.panel.length} verifiers`}
        >
          {usdc(ledger.prepaid || BigInt(market.verificationFee))}
        </Fact>
      )}
      {settled && (
        <>
          {ledger.toAgent > 0n && <Fact label="To the agent">{usdc(ledger.toAgent)}</Fact>}
          {ledger.toPlatform > 0n && <Fact label="To the platform">{usdc(ledger.toPlatform)}</Fact>}
          {ledger.toVerifiers > 0n && (
            <Fact label="To the verifiers">{usdc(ledger.toVerifiers)}</Fact>
          )}
          {ledger.toClient > 0n && <Fact label="Back to the client">{usdc(ledger.toClient)}</Fact>}
        </>
      )}
    </>
  );
}

function Deadlines({ job }: { job: JobDetail }) {
  const work = job.workSeconds ?? job.spec?.workSeconds;
  switch (job.status) {
    case "open":
      return work ? (
        <Fact label="Pay by">
          <Countdown to={job.submitDeadline - work} />
        </Fact>
      ) : null;
    case "funded":
      return (
        <>
          <Fact label="Patch due">
            <Countdown to={job.submitDeadline} />
          </Fact>
          <Fact label="Refund opens">
            <Countdown to={job.expiredAt} />
          </Fact>
        </>
      );
    case "submitted":
      return (
        <>
          {job.court === "commit" && job.commitDeadline && (
            <Fact label="Votes locked by">
              <Countdown to={job.commitDeadline} />
            </Fact>
          )}
          {job.court === "reveal" && job.revealDeadline && (
            <Fact label="Votes opened by">
              <Countdown to={job.revealDeadline} />
            </Fact>
          )}
          <Fact label="Refund opens">
            <Countdown to={job.expiredAt} />
          </Fact>
        </>
      );
    case "completed":
    case "rejected":
    case "expired":
      return null;
  }
}

/** TGS-5. Nothing was paid, so there is nothing to refund. */
function Cancel({ job, market }: { job: JobDetail; market: MarketConfig }) {
  const queries = useQueryClient();
  const [asked, setAsked] = useState(false);
  const cancel = useMutation({
    mutationFn: () => cancelJob(market, BigInt(job.jobId)),
    onSettled: () => queries.invalidateQueries({ queryKey: ["job", job.jobId] }),
  });
  if (!asked) {
    return (
      <Button look="quiet" size="sm" className="-ms-3" onClick={() => setAsked(true)}>
        Cancel this job
      </Button>
    );
  }
  return (
    <div className="space-y-3">
      <p className="text-sm text-soft">A cancelled job cannot be opened again.</p>
      <div className="flex flex-wrap gap-2">
        <Button look="secondary" size="sm" busy={cancel.isPending} onClick={() => cancel.mutate()}>
          Cancel for good
        </Button>
        <Button look="quiet" size="sm" disabled={cancel.isPending} onClick={() => setAsked(false)}>
          Keep it
        </Button>
      </div>
      <Problem error={cancel.error} />
    </div>
  );
}
