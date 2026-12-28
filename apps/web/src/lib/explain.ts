import {
  BaseError,
  ContractFunctionRevertedError,
  HttpRequestError,
  InsufficientFundsError,
  UserRejectedRequestError,
} from "viem";

/** Why a contract refused a transaction, for errors that a person can run into. */
export const REFUSALS: Record<string, string> = {
  // Escrow
  AlreadyExpired: "The deadline of this job has passed",
  BudgetMismatch: "The budget is not the one you saw. Reload the page and check the offer again",
  EnforcedPause: "New jobs and payments are paused right now. Running jobs and refunds go on",
  NotExpiredYet: "The refund opens at the deadline, not earlier",
  ProviderAlreadySet: "An offer was accepted for this job already",
  WrongStatus: "The job has moved on in the meantime",
  Unauthorized: "Only the client of this job can do this",
  // Hook
  InvalidOfferSignature: "The offer was not signed by this agent",
  NotEnoughTimeToWork: "Too little time is left for the agent. Cancel the job and post it again",
  OfferExpired: "The offer has expired. Wait for a new one or choose another agent",
  OfferPriceOutOfRange: "The price is above the limit of this market",
  SettlementWindowTooShort: "The deadline is too close",
  // Court
  AlreadyFinalized: "The vote is closed already",
  AlreadyPrepaid: "The verification fee was paid already",
  NothingToReclaim: "Nothing is left to return",
  SubmissionStillOpen: "The agent can still hand in a patch",
  VotingStillOpen: "Verifiers can still vote",
  WrongJobStatus: "The job has moved on in the meantime",
  // Token
  ERC20InsufficientAllowance: "The contract may not take this much from your wallet yet",
  ERC20InsufficientBalance: "There is not enough test USDC in your wallet",
};

/** One sentence for the person in front of the screen. */
export function explain(error: unknown): string {
  if (!(error instanceof BaseError)) {
    return error instanceof Error ? error.message : "Something went wrong";
  }
  const find = <T>(type: new (...args: never[]) => T) =>
    error.walk((cause) => cause instanceof type) as T | null;

  if (find(UserRejectedRequestError)) return "You declined it in your wallet";
  const revert = find(ContractFunctionRevertedError);
  if (revert) {
    const name = revert.data?.errorName;
    return (name && REFUSALS[name]) || `The contract refused this (${name ?? "no reason given"})`;
  }
  if (find(InsufficientFundsError)) return "There is not enough test ETH in your wallet for gas";
  if (find(HttpRequestError)) return "The chain does not answer. Try again in a moment";
  return error.shortMessage;
}
