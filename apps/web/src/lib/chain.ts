import {
  type Address,
  agenticCommerceAbi,
  encodeAcceptedOffer,
  type Hex32,
  jobStatusFrom,
  marketHookAbi,
  type MarketConfig,
  type OfferView,
  testUsdcAbi,
  verificationCourtAbi,
} from "@payonpass/shared";
import {
  type Abi,
  isAddressEqual,
  parseEventLogs,
  type TransactionReceipt,
  zeroAddress,
} from "viem";
import {
  getConnection,
  getPublicClient,
  simulateContract,
  switchChain,
  waitForTransactionReceipt,
  writeContract,
} from "wagmi/actions";

import { syncClock } from "./clock";
import type { PaymentState, PaymentStep } from "./payment";
import type { ChainJob, Rescue } from "./rescue";
import { type ChainId, wagmiConfig } from "./wagmi";

/** What the client agrees to. The offer is only needed until it is accepted on the chain. */
export interface Deal {
  jobId: bigint;
  specHash: Hex32;
  price: bigint;
  offer: OfferView | null;
}

/** Time for offers. The work and the settlement window come after it. */
const OFFER_WINDOW = 86_400n;

/** A call into one contract can fail in another one, so every error of the market is known everywhere. */
const ERRORS = [agenticCommerceAbi, marketHookAbi, verificationCourtAbi, testUsdcAbi].flatMap(
  (abi) => (abi as Abi).filter((entry) => entry.type === "error"),
);

interface Call {
  address: Address;
  abi: Abi;
  functionName: string;
  args: readonly unknown[];
}

/** Tries the call first, so a refusal is explained before the wallet asks for anything. */
async function send(market: MarketConfig, call: Call): Promise<TransactionReceipt> {
  const chainId = market.chainId as ChainId;
  const connection = getConnection(wagmiConfig);
  if (!connection.address) throw new Error("Connect a wallet first");
  if (connection.chainId !== chainId) await switchChain(wagmiConfig, { chainId });

  const functions = call.abi.filter((entry) => entry.type !== "error");
  const { request } = await simulateContract(wagmiConfig, {
    ...call,
    abi: [...functions, ...ERRORS],
    account: connection.address,
    chainId,
  });
  const hash = await writeContract(wagmiConfig, request);
  const receipt = await waitForTransactionReceipt(wagmiConfig, { hash, chainId });
  if (receipt.status !== "success") {
    throw new Error("The transaction failed. Nothing was paid except gas");
  }
  return receipt;
}

function client(market: MarketConfig) {
  return getPublicClient(wagmiConfig, { chainId: market.chainId as ChainId });
}

// ------------------------------------------------------------------- Reading

export async function readChainTime(market: MarketConfig): Promise<bigint> {
  const { timestamp } = await client(market).getBlock({ blockTag: "latest" });
  syncClock(timestamp);
  return timestamp;
}

export function readBalance(market: MarketConfig, wallet: Address): Promise<bigint> {
  return client(market).readContract({
    address: market.contracts.usdc,
    abi: testUsdcAbi,
    functionName: "balanceOf",
    args: [wallet],
  });
}

export async function readChainJob(market: MarketConfig, jobId: bigint): Promise<ChainJob> {
  const { commerce, court, marketHook } = market.contracts;
  const chain = client(market);
  const [job, prepaid, round, canFinalize] = await Promise.all([
    chain.readContract({
      address: commerce,
      abi: agenticCommerceAbi,
      functionName: "getJob",
      args: [jobId],
    }),
    chain.readContract({
      address: court,
      abi: verificationCourtAbi,
      functionName: "prepaidOf",
      args: [jobId],
    }),
    chain.readContract({
      address: court,
      abi: verificationCourtAbi,
      functionName: "roundOf",
      args: [jobId],
    }),
    chain.readContract({
      address: court,
      abi: verificationCourtAbi,
      functionName: "canFinalize",
      args: [jobId],
    }),
    readChainTime(market),
  ]);
  const submitDeadline = await chain.readContract({
    address: marketHook,
    abi: marketHookAbi,
    functionName: "submitDeadline",
    args: [BigInt(job.expiredAt)],
  });
  return {
    client: job.client,
    status: jobStatusFrom(job.status),
    budget: BigInt(job.budget),
    prepaid,
    submitDeadline: Number(submitDeadline),
    expiredAt: Number(job.expiredAt),
    hasRound: round.commitDeadline !== 0n,
    canFinalize,
  };
}

export async function readPayment(
  market: MarketConfig,
  jobId: bigint,
): Promise<PaymentState & { balance: bigint }> {
  const { commerce, court, usdc } = market.contracts;
  const chain = client(market);
  const job = await chain.readContract({
    address: commerce,
    abi: agenticCommerceAbi,
    functionName: "getJob",
    args: [jobId],
  });
  const allowance = (spender: Address) =>
    chain.readContract({
      address: usdc,
      abi: testUsdcAbi,
      functionName: "allowance",
      args: [job.client, spender],
    });
  const [prepaid, feeAllowance, priceAllowance, balance] = await Promise.all([
    chain.readContract({
      address: court,
      abi: verificationCourtAbi,
      functionName: "prepaidOf",
      args: [jobId],
    }),
    allowance(court),
    allowance(commerce),
    readBalance(market, job.client),
  ]);
  return {
    provider: isAddressEqual(job.provider, zeroAddress) ? null : job.provider,
    budget: BigInt(job.budget),
    prepaid,
    funded: jobStatusFrom(job.status) !== "open",
    feeAllowance,
    priceAllowance,
    balance,
  };
}

// ------------------------------------------------------------------- Writing

/** Posts a task on the chain and returns the number of the new job (TGS-4). */
export async function createJob(
  market: MarketConfig,
  specHash: Hex32,
  workSeconds: number,
): Promise<bigint> {
  const { commerce, court, marketHook } = market.contracts;
  const expiredAt =
    (await readChainTime(market)) +
    OFFER_WINDOW +
    BigInt(workSeconds) +
    BigInt(market.settlementSeconds);
  const { logs } = await send(market, {
    address: commerce,
    abi: agenticCommerceAbi,
    functionName: "createJob",
    args: [zeroAddress, court, expiredAt, specHash, marketHook],
  });
  const [created] = parseEventLogs({ abi: agenticCommerceAbi, eventName: "JobCreated", logs });
  if (!created) throw new Error("The contract did not report a new job");
  return created.args.jobId;
}

export async function takeStep(
  market: MarketConfig,
  { jobId, specHash, price, offer }: Deal,
  step: PaymentStep,
): Promise<TransactionReceipt> {
  const { commerce, court, usdc } = market.contracts;
  const escrow = { address: commerce, abi: agenticCommerceAbi };
  const token = { address: usdc, abi: testUsdcAbi, functionName: "approve" };
  switch (step) {
    case "accept": {
      if (!offer) throw new Error("Choose an offer first");
      const terms = {
        jobId,
        specHash,
        provider: offer.agent,
        price,
        workSeconds: BigInt(offer.workSeconds),
        expiresAt: BigInt(offer.expiresAt),
      };
      return send(market, {
        ...escrow,
        functionName: "setProvider",
        args: [jobId, offer.agent, encodeAcceptedOffer(terms, offer.signature)],
      });
    }
    case "setBudget":
      return send(market, { ...escrow, functionName: "setBudget", args: [jobId, price, "0x"] });
    case "allowFee":
      return send(market, { ...token, args: [court, BigInt(market.verificationFee)] });
    case "allowPrice":
      return send(market, { ...token, args: [commerce, price] });
    case "prepay":
      return send(market, {
        address: court,
        abi: verificationCourtAbi,
        functionName: "prepay",
        args: [jobId],
      });
    case "fund":
      return send(market, { ...escrow, functionName: "fund", args: [jobId, price, "0x"] });
  }
}

/** Closes a job that was never paid (TGS-5). */
export function cancelJob(market: MarketConfig, jobId: bigint): Promise<TransactionReceipt> {
  return send(market, {
    address: market.contracts.commerce,
    abi: agenticCommerceAbi,
    functionName: "reject",
    args: [jobId, `0x${"0".repeat(64)}`, "0x"],
  });
}

/** Moves a stuck job forward. Works for every wallet. */
export function rescueJob(
  market: MarketConfig,
  jobId: bigint,
  rescue: Rescue,
): Promise<TransactionReceipt> {
  const { commerce, court } = market.contracts;
  return send(market, {
    ...(rescue === "claimRefund"
      ? { address: commerce, abi: agenticCommerceAbi }
      : { address: court, abi: verificationCourtAbi }),
    functionName: rescue,
    args: [jobId],
  });
}

/** Play money for the local chain. Its stand-in for USDC lets anybody mint. */
export function mintTestUsdc(market: MarketConfig, wallet: Address): Promise<TransactionReceipt> {
  return send(market, {
    address: market.contracts.usdc,
    abi: testUsdcAbi,
    functionName: "mint",
    args: [wallet, 200_000_000n],
  });
}
