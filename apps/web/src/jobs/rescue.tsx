"use client";

import { formatUsdc, type JobStatus } from "@payonpass/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useConnection } from "wagmi";

import { Address } from "@/components/address";
import { Bar } from "@/components/bar";
import { ConnectButton } from "@/components/connect";
import { Countdown } from "@/components/time";
import { Button, Card, Problem } from "@/components/ui";
import { rescueJob } from "@/lib/chain";
import { useNow } from "@/lib/clock";
import { useChainJob, useMarket } from "@/lib/queries";
import { type Rescue, rescueFor } from "@/lib/rescue";
import { useLasting } from "@/lib/use-lasting";

import { Fact } from "./section";

/** The keeper needs a few seconds. Asking people for help before that would only confuse them. */
const PATIENCE_MS = 10_000;

const TEXTS: Record<Rescue, { title: string; text: string; button: string }> = {
  finalize: {
    title: "The vote can be closed",
    text: "The contract knows the result and waits for someone to ask for it.",
    button: "Close the vote",
  },
  rejectNoSubmission: {
    title: "No patch arrived in time",
    text: "The job can be closed. The budget and the verification fee go back to the client.",
    button: "Close and refund",
  },
  claimRefund: {
    title: "The deadline has passed",
    text: "The budget can go back to the client now.",
    button: "Send the refund",
  },
  reclaimPrepaid: {
    title: "The verification fee was not used",
    text: "It can go back to the client now.",
    button: "Return the fee",
  },
};

/**
 * The way out when our services do not do their part. It reads and writes the chain directly, and every wallet can
 * use it (DNA-4).
 */
export function RescuePanel({ jobId }: { jobId: string }) {
  const market = useMarket();
  const queries = useQueryClient();
  const { address } = useConnection();
  const { data: job } = useChainJob(jobId);
  const now = useNow();
  const rescue = useLasting(job && now > 0 ? rescueFor(job, now) : null, PATIENCE_MS);
  const send = useMutation({
    mutationFn: (which: Rescue) => rescueJob(market!, BigInt(jobId), which),
    onSettled: () => queries.invalidateQueries({ queryKey: ["job", jobId] }),
  });

  if (!rescue || !market) return null;
  const { title, text, button } = TEXTS[rescue];
  return (
    <Card aria-label={title} className="enter space-y-3 p-5 text-sm">
      <h2 className="text-base font-medium">{title}</h2>
      <p className="text-soft">
        {text} The keeper of this market normally does this by itself. If it does not, any wallet
        can.
      </p>
      {address ? (
        <Button size="sm" busy={send.isPending} onClick={() => send.mutate(rescue)}>
          {button}
        </Button>
      ) : (
        <ConnectButton size="sm" />
      )}
      <Problem error={send.error} />
    </Card>
  );
}

const STATUS: Record<JobStatus, { label: string; caption: string | null }> = {
  open: { label: "Open, nothing is locked", caption: null },
  funded: { label: "Paid in, waiting for a patch", caption: "Locked in the contract" },
  submitted: { label: "Patch handed in", caption: "Locked in the contract" },
  completed: { label: "Agent paid", caption: "Paid out" },
  rejected: { label: "Closed", caption: "Back with the client" },
  expired: { label: "Refunded after the deadline", caption: "Back with the client" },
};

/** What is left of the job page when our servers are gone: the contracts themselves. */
export function ChainOnlyPanel({ jobId }: { jobId: string }) {
  const { data: job, error } = useChainJob(jobId);
  if (!job) return <Problem error={error} />;
  const { label, caption } = STATUS[job.status];
  const locked = job.status === "funded" || job.status === "submitted";
  return (
    <div className="space-y-4">
      <Card aria-label="What the contract says" className="space-y-4 p-5">
        <h2 className="text-lg">What the contract says</h2>
        {caption && job.budget > 0n && (
          <Bar amount={job.budget} caption={caption} locked={locked} punches={[]} />
        )}
        <dl className="divide-y divide-line">
          <Fact label="Status">{label}</Fact>
          <Fact label="Prepaid verification">
            <span className="font-mono tabular-nums">{formatUsdc(job.prepaid)}</span>
          </Fact>
          {locked && (
            <Fact label="Refund opens">
              <Countdown to={job.expiredAt} />
            </Fact>
          )}
          <Fact label="Client">
            <Address value={job.client} />
          </Fact>
        </dl>
      </Card>
      <RescuePanel jobId={jobId} />
    </div>
  );
}
