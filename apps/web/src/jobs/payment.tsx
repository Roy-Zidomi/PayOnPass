"use client";

import {
  CHAINS,
  formatUsdc,
  type JobDetail,
  type OfferView,
  type SupportedChainId,
} from "@payonpass/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Check } from "lucide-react";
import { useState } from "react";

import { Button, Card, Notice, Placeholder, Problem, Spinner } from "@/components/ui";
import { mintTestUsdc, readPayment, takeStep } from "@/lib/chain";
import { cx } from "@/lib/cx";
import { isDone, PAYMENT_STEPS, type PaymentStep } from "@/lib/payment";
import { useMarket, usePayment } from "@/lib/queries";

/**
 * Accepting an offer takes six transactions. What is done already is read from the chain, so this can be left and
 * continued at any time.
 */
export function Payment({
  job,
  price,
  offer,
  agent,
}: {
  job: JobDetail;
  price: bigint;
  offer: OfferView | null;
  agent: string;
}) {
  const market = useMarket();
  const queries = useQueryClient();
  const { data: state, error: readError } = usePayment(job.jobId, true);
  const [current, setCurrent] = useState<PaymentStep | null>(null);
  const jobId = BigInt(job.jobId);
  const fee = BigInt(market?.verificationFee ?? 0);
  const terms = { price, fee };

  const refresh = () => queries.invalidateQueries({ queryKey: ["job", job.jobId] });
  const pay = useMutation({
    mutationFn: async () => {
      if (!market) return;
      for (const step of PAYMENT_STEPS) {
        // The last attempt may have got further than this page knows.
        if (isDone(step, await readPayment(market, jobId), terms)) continue;
        setCurrent(step);
        await takeStep(market, { jobId, specHash: job.specHash, price, offer }, step);
        await queries.invalidateQueries({ queryKey: ["job", job.jobId, "payment"] });
      }
    },
    onSettled: () => {
      setCurrent(null);
      void queries.invalidateQueries({ queryKey: ["balance"] });
      return refresh();
    },
  });
  const mint = useMutation({
    mutationFn: () => mintTestUsdc(market!, job.client),
    onSettled: () => {
      void queries.invalidateQueries({ queryKey: ["balance"] });
      return refresh();
    },
  });

  if (!market || !state) {
    return readError ? <Problem error={readError} /> : <Placeholder className="h-80" />;
  }
  const missing = (state.funded ? 0n : price) + (state.prepaid > 0n ? 0n : fee);
  const short = state.balance < missing;
  const started = isDone("accept", state, terms);
  const isLocal = CHAINS[market.chainId as SupportedChainId].explorer === null;
  const labels: Record<PaymentStep, string> = {
    accept: `Accept the offer of ${agent}`,
    setBudget: `Set the budget to ${formatUsdc(price)}`,
    allowFee: `Allow the court to take ${formatUsdc(fee)}`,
    allowPrice: `Allow the escrow to take ${formatUsdc(price)}`,
    prepay: "Prepay the verification",
    fund: "Lock the budget",
  };

  return (
    <Card aria-label={`Pay ${agent}`} className="space-y-5 p-5">
      <div className="space-y-1">
        <h3 className="text-lg">Pay {formatUsdc(price + fee)} USDC</h3>
        <p className="text-sm text-soft tabular-nums">
          {formatUsdc(price)} for {agent} and {formatUsdc(fee)} for the verification. You have{" "}
          {formatUsdc(state.balance)}.
        </p>
      </div>

      {/* PRD 8.2 and 8.4: the client has to know both before paying. */}
      <ul className="list-disc space-y-1 ps-5 text-sm text-soft">
        <li>
          If the patch fails, the budget comes back to you. The {formatUsdc(fee)} for the
          verification does not, because verifiers earn the same for a fail.
        </li>
        <li>
          Only the tests of this task count. A patch can pass them and still be wrong somewhere
          else.
        </li>
      </ul>

      <ol className="divide-y divide-line border-y border-line text-sm">
        {PAYMENT_STEPS.map((step, index) => {
          const done = isDone(step, state, terms);
          const active = current === step && !done;
          return (
            <li
              key={step}
              className={cx(
                "flex min-h-11 items-center gap-3 py-2 transition-colors",
                done || active ? "text-ink" : "text-soft",
              )}
            >
              <span className="grid size-5 shrink-0 place-items-center font-mono text-xs">
                {done ? (
                  <Check aria-hidden size={16} strokeWidth={1.5} className="text-pass" />
                ) : active ? (
                  <Spinner />
                ) : (
                  index + 1
                )}
              </span>
              {labels[step]}
              {done && <span className="sr-only"> (done)</span>}
              {active && (
                <span className="ms-auto hidden text-faint sm:block">
                  Confirm it in your wallet
                </span>
              )}
            </li>
          );
        })}
      </ol>

      <Problem error={pay.error ?? mint.error} />
      {short && (
        <Notice>
          You need {formatUsdc(missing - state.balance)} more test USDC.{" "}
          {!isLocal && "The wallet menu shows where to get some."}
        </Notice>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <Button busy={pay.isPending} disabled={short} onClick={() => pay.mutate()}>
          {pay.isPending
            ? "Paying"
            : started || pay.isError
              ? "Continue"
              : `Accept and pay ${formatUsdc(price + fee)} USDC`}
        </Button>
        {short && isLocal && (
          <Button look="secondary" busy={mint.isPending} onClick={() => mint.mutate()}>
            Get 200 test USDC
          </Button>
        )}
      </div>
      <p className="text-xs text-faint">
        Your wallet asks for each step. You can stop after any of them and go on later.
      </p>
    </Card>
  );
}
