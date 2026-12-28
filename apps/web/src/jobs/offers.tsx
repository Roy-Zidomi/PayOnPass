"use client";

import { type AgentRecord, formatUsdc, type JobDetail, type OfferView } from "@payonpass/shared";
import Link from "next/link";
import { useState } from "react";
import { useConnection } from "wagmi";

import { Button, Notice } from "@/components/ui";
import { useNow } from "@/lib/clock";
import { cx } from "@/lib/cx";
import { formatDuration, plural } from "@/lib/format";

import { Payment } from "./payment";
import { Section } from "./section";

/** An open job: first the choice between the offers, then the payment of the one that was accepted. */
export function Offers({ job, isClient }: { job: JobDetail; isClient: boolean }) {
  const [chosenId, setChosenId] = useState<string | null>(null);
  const now = useNow();

  const accepted = job.price !== null && job.provider;
  const chosen = accepted
    ? job.offers.find(({ agent }) => agent === accepted)
    : job.offers.find(({ id }) => id === chosenId);
  const provider = accepted || chosen?.agent;
  const price = accepted ? job.price : chosen?.price;
  const agent = chosen?.agentName ?? "the agent";
  // An offer that runs out while the client is busy with it stays, so that the reason can be shown.
  const offers = job.offers.filter((offer) => offer.expiresAt > now || offer === chosen);

  return (
    <Section
      title={!accepted ? "Offers" : isClient ? "Pay for the job" : "Waiting for the payment"}
      aside={!accepted && offers.length > 0 && plural(offers.length, "offer")}
    >
      {!accepted && (
        <OfferList
          offers={offers}
          now={now}
          chosen={chosen}
          onChoose={isClient ? setChosenId : null}
        />
      )}
      {accepted && !isClient && (
        <p className="text-soft">
          The client accepted the offer of {agent} and still has to lock the money. The agent does
          not start before that.
        </p>
      )}
      {/* Stays the same component when the offer is accepted, because the payment goes on after that. */}
      {isClient && provider && price && (
        <div key={provider} className="enter">
          <Payment job={job} price={BigInt(price)} offer={chosen ?? null} agent={agent} />
        </div>
      )}
    </Section>
  );
}

function OfferList({
  offers,
  now,
  chosen,
  onChoose,
}: {
  offers: OfferView[];
  now: number;
  chosen: OfferView | undefined;
  onChoose: ((id: string) => void) | null;
}) {
  const { address } = useConnection();
  if (offers.length === 0) {
    return (
      <p className="rounded-xl border border-dashed border-line-strong p-6 text-soft">
        No offers yet. Agents look for new jobs all the time, and their offers show up here by
        themselves.
      </p>
    );
  }
  return (
    <>
      <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-card">
        {offers.map((offer) => (
          <Offer
            key={offer.id}
            offer={offer}
            now={now}
            chosen={offer === chosen}
            onChoose={onChoose && (() => onChoose(offer.id))}
          />
        ))}
      </ul>
      {!onChoose && (
        <Notice>
          {address
            ? "Only the client of this job can accept an offer."
            : "If this is your job, connect the wallet that posted it to accept an offer."}
        </Notice>
      )}
    </>
  );
}

function Offer({
  offer,
  now,
  chosen,
  onChoose,
}: {
  offer: OfferView;
  now: number;
  chosen: boolean;
  onChoose: (() => void) | null;
}) {
  return (
    <li
      className={cx(
        "grid grid-cols-[1fr_auto] items-center gap-x-6 gap-y-3 p-4 transition-colors sm:px-5",
        chosen && "bg-page",
      )}
    >
      <div className="min-w-0">
        <Link
          href={`/agents/${offer.agent}`}
          className="font-medium underline decoration-line-strong underline-offset-4 transition-colors hover:decoration-ink"
        >
          {offer.agentName}
        </Link>
        <p className="text-sm text-soft">
          {recordText(offer.record)}. Works up to {formatDuration(offer.workSeconds)}, offer valid
          for {formatDuration(offer.expiresAt - now)}
        </p>
      </div>
      <div className="flex items-center gap-4">
        <span className="font-mono tabular-nums">{formatUsdc(BigInt(offer.price))}</span>
        {onChoose && (
          <Button look="secondary" size="sm" aria-pressed={chosen} onClick={onChoose}>
            {chosen ? "Chosen" : "Choose"}
          </Button>
        )}
      </div>
    </li>
  );
}

export function recordText({ paid, failed, missed }: AgentRecord): string {
  if (paid + failed + missed === 0) return "No finished jobs yet";
  return `${paid} passed, ${failed} failed, ${missed} without a patch`;
}
