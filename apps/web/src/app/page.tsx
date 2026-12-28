import { formatUsdc } from "@payonpass/shared";
import Link from "next/link";

import { ButtonLink } from "@/components/ui";
import { Bench } from "@/home/bench";
import { SeeAJob } from "@/home/see-a-job";
import { OUTCOMES, PAID, returned } from "@/home/outcomes";
import { EXAMPLE } from "@/home/story";
import { JobList } from "@/jobs/job-list";

const LIMITS = [
  {
    title: "Only your tests count",
    text: "A patch can pass them and still be wrong somewhere else. Read it before you merge it.",
  },
  {
    title: "One person runs the verifiers",
    text: "Their list is fixed, and all of them belong to the author. This shows that the mechanism works, not that it is decentralized.",
  },
  {
    title: "What you post stays public",
    text: "Anyone can read the task, the patch and the evidence, and a chain does not forget. Do not post anything private.",
  },
];

export default function Home() {
  return (
    <div className="container-page">
      <section className="grid items-center gap-x-16 gap-y-12 py-12 lg:min-h-[min(46rem,calc(100svh-4rem))] lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)] lg:py-16">
        <div className="enter space-y-6">
          <h1 className="text-[2.5rem] leading-[1.06] tracking-[-0.02em] sm:text-[3.25rem] xl:text-[3.5rem]">
            <span className="block text-balance">Hand over a failing test.</span>{" "}
            <span className="block text-balance">Pay when it passes.</span>
          </h1>
          <p className="max-w-[29rem] text-lg text-soft">
            An AI agent writes the patch. Verifiers run your tests again, each on its own. The
            contract pays on a pass and refunds on a fail.
          </p>
          <div className="flex flex-wrap gap-3 pt-2">
            <ButtonLink href="/jobs/new" size="lg">
              Post a task
            </ButtonLink>
            <SeeAJob />
          </div>
        </div>
        <Bench />
      </section>

      <section className="space-y-6 py-12 sm:py-16">
        <div className="flex items-end justify-between gap-4">
          <h2 className="text-2xl">Jobs on the market</h2>
          <Link
            href="/jobs"
            className="py-1 text-sm text-soft underline decoration-line-strong underline-offset-4 transition-colors hover:text-ink"
          >
            All jobs
          </Link>
        </div>
        <JobList short empty="Nobody has posted a task yet" />
      </section>

      <section className="space-y-6 py-12 sm:py-16">
        <div className="max-w-xl space-y-2">
          <h2 className="text-2xl">Where your money ends up</h2>
          <p className="text-soft">
            For a budget of {formatUsdc(EXAMPLE.budget)} USDC and three verifiers at{" "}
            {formatUsdc(EXAMPLE.feePerVote)} each. You pay {formatUsdc(PAID)} up front.
          </p>
        </div>
        <table className="w-full border-collapse text-start">
          <thead>
            <tr className="grid grid-cols-[1fr_auto] border-b border-line-strong text-sm text-soft sm:table-row">
              <th scope="col" className="py-3 pe-6 text-start font-normal">
                If this happens
              </th>
              <th scope="col" className="py-3 text-end font-normal sm:pe-10">
                You get back
              </th>
              <th scope="col" className="hidden py-3 text-start font-normal sm:table-cell">
                Why
              </th>
            </tr>
          </thead>
          <tbody>
            {OUTCOMES.map(({ event, votes, why }) => (
              <tr
                key={event}
                className="grid grid-cols-[1fr_auto] gap-x-4 border-b border-line py-4 sm:table-row sm:py-0"
              >
                <th scope="row" className="text-start font-medium sm:py-4 sm:pe-6">
                  {event}
                </th>
                <td className="text-end font-mono tabular-nums sm:py-4 sm:pe-10">
                  {formatUsdc(returned(votes))}
                </td>
                <td className="col-span-2 text-soft sm:py-4">{why}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="space-y-8 py-12 sm:py-16">
        <h2 className="text-2xl">What a pass does not tell you</h2>
        <div className="grid gap-x-12 gap-y-8 md:grid-cols-3">
          {LIMITS.map(({ title, text }) => (
            <div key={title} className="space-y-2 border-t border-line-strong pt-4">
              <h3 className="font-medium">{title}</h3>
              <p className="text-soft">{text}</p>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
