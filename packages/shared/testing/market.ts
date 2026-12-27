import {
  type Chain,
  createPublicClient,
  createTestClient,
  createWalletClient,
  type Hex,
  http,
  type HttpTransport,
  keccak256,
  parseEventLogs,
  type PublicClient,
  type TestClient,
  type TransactionReceipt,
  toHex,
  type WalletClient,
} from "viem";
import { type HDAccount, mnemonicToAccount } from "viem/accounts";
import { foundry } from "viem/chains";

import { agenticCommerceAbi, testUsdcAbi, verificationCourtAbi } from "../src/abi/index.ts";
import type { VoteVerdict } from "../src/evidence.ts";
import type { Address, Hex32 } from "../src/hex.ts";
import type { Deployment } from "../src/node/config.ts";
import { encodeAcceptedOffer, type Offer, offerTypedData } from "../src/offer.ts";
import { COURT_VERDICTS } from "../src/status.ts";

/** Accounts of a local Anvil chain, by role. The chain itself signs for them when a test asks. */
export const LOCAL_ACCOUNTS = {
  deployer: "0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266",
  client: "0x70997970c51812dc3a010c7d01b50e0d17dc79c8",
  agent: "0x3c44cdddb6a900fa2b585dd299e03d12fa4293bc",
  verifier: "0x90f79bf6eb2c4f870365e785982e1f101e93b906",
  keeper: "0x15d34aaf54267db7d7c367839aaf71a00a2c6a65",
  carelessAgent: "0x9965507d1a55bcc2695c58ba16fb37d819b0a4dc",
  stranger: "0x976ea74026e726554db657fa54763abd0c3a0aa9",
} as const satisfies Record<string, Address>;

/**
 * The phrase every Anvil chain uses unless told otherwise. It is public, so these accounts are worthless on any
 * other chain. Services need a real key even locally, and take it from here.
 */
const ANVIL_PHRASE = "test test test test test test test test test test test junk";
const ACCOUNT_ORDER = Object.keys(LOCAL_ACCOUNTS) as (keyof typeof LOCAL_ACCOUNTS)[];

export function localAccount(role: keyof typeof LOCAL_ACCOUNTS): HDAccount {
  return mnemonicToAccount(ANVIL_PHRASE, { addressIndex: ACCOUNT_ORDER.indexOf(role) });
}

const USDC = 1_000_000n;
/** The salt only has to be secret on a real network. */
const SALT = keccak256(toHex("local test salt"));

type Receipt = TransactionReceipt;

/** Plays every role of the market against a local chain. For tests and the local demo only. */
export class LocalMarket {
  readonly deployment: Deployment;
  readonly client: PublicClient<HttpTransport, Chain>;
  readonly test: TestClient<"anvil", HttpTransport, Chain>;
  readonly #wallet: WalletClient<HttpTransport, Chain>;

  constructor(rpcUrl: string, deployment: Deployment) {
    const settings = { chain: foundry, transport: http(rpcUrl), pollingInterval: 50, cacheTime: 0 };
    this.deployment = deployment;
    this.client = createPublicClient(settings);
    this.test = createTestClient({ ...settings, mode: "anvil" });
    this.#wallet = createWalletClient(settings);
  }

  async now(): Promise<bigint> {
    return (await this.client.getBlock({ blockTag: "latest" })).timestamp;
  }

  async warp(seconds: number): Promise<void> {
    await this.test.increaseTime({ seconds });
    await this.test.mine({ blocks: 1 });
  }

  /** Mines until everything that has happened so far is in a finalized block. */
  async settleBlocks(): Promise<void> {
    await this.test.mine({ blocks: 3 });
  }

  async send(
    from: Address,
    call: {
      address: Address;
      abi: readonly unknown[];
      functionName: string;
      args?: readonly unknown[];
    },
  ): Promise<Receipt> {
    const { request } = await this.client.simulateContract({ ...call, account: from } as never);
    const hash = await this.#wallet.writeContract(request as never);
    return this.client.waitForTransactionReceipt({ hash });
  }

  async mint(to: Address, amount: bigint): Promise<void> {
    await this.send(LOCAL_ACCOUNTS.deployer, {
      address: this.deployment.usdc,
      abi: testUsdcAbi,
      functionName: "mint",
      args: [to, amount],
    });
  }

  balanceOf(account: Address): Promise<bigint> {
    return this.client.readContract({
      address: this.deployment.usdc,
      abi: testUsdcAbi,
      functionName: "balanceOf",
      args: [account],
    });
  }

  /** Opens a job the way the app does: 24 hours for offers, the work time, 6 hours to settle. */
  async createJob(specHash: Hex32, workSeconds = 3600): Promise<bigint> {
    const { commerce, court, marketHook } = this.deployment;
    const expiredAt = (await this.now()) + 86_400n + BigInt(workSeconds) + 21_600n;
    const receipt = await this.send(LOCAL_ACCOUNTS.client, {
      address: commerce,
      abi: agenticCommerceAbi,
      functionName: "createJob",
      args: [`0x${"0".repeat(40)}`, court, expiredAt, specHash, marketHook],
    });
    const [created] = parseEventLogs({
      abi: agenticCommerceAbi,
      eventName: "JobCreated",
      logs: receipt.logs,
    });
    if (!created) throw new Error("createJob emitted no event");
    return created.args.jobId;
  }

  async makeOffer(
    jobId: bigint,
    specHash: Hex32,
    terms: { provider?: Address; price?: bigint; workSeconds?: bigint } = {},
  ): Promise<{ offer: Offer; signature: Hex }> {
    const provider = terms.provider ?? LOCAL_ACCOUNTS.agent;
    const offer = {
      jobId,
      specHash,
      provider,
      price: terms.price ?? 50n * USDC,
      workSeconds: terms.workSeconds ?? 3600n,
      expiresAt: (await this.now()) + 3600n,
    };
    const signature = await this.#wallet.signTypedData({
      account: provider,
      ...offerTypedData(this.deployment.chainId, this.deployment.marketHook, offer),
    });
    return { offer, signature };
  }

  async acceptOffer(offer: Offer, signature: Hex): Promise<void> {
    const { commerce } = this.deployment;
    const optParams = encodeAcceptedOffer(offer, signature);
    await this.send(LOCAL_ACCOUNTS.client, {
      address: commerce,
      abi: agenticCommerceAbi,
      functionName: "setProvider",
      args: [offer.jobId, offer.provider, optParams],
    });
    await this.send(LOCAL_ACCOUNTS.client, {
      address: commerce,
      abi: agenticCommerceAbi,
      functionName: "setBudget",
      args: [offer.jobId, offer.price, "0x"],
    });
  }

  async fund(jobId: bigint, price: bigint): Promise<void> {
    const { commerce, court, usdc } = this.deployment;
    const from = LOCAL_ACCOUNTS.client;
    const fee = await this.client.readContract({
      address: court,
      abi: verificationCourtAbi,
      functionName: "verificationFee",
    });
    await this.mint(from, price + fee);
    const approve = { address: usdc, abi: testUsdcAbi, functionName: "approve" };
    await this.send(from, { ...approve, args: [court, fee] });
    await this.send(from, { ...approve, args: [commerce, price] });
    await this.send(from, {
      address: court,
      abi: verificationCourtAbi,
      functionName: "prepay",
      args: [jobId],
    });
    await this.send(from, {
      address: commerce,
      abi: agenticCommerceAbi,
      functionName: "fund",
      args: [jobId, price, "0x"],
    });
  }

  /** From nothing to a job that holds money. */
  async fundedJob(specHash: Hex32, provider: Address = LOCAL_ACCOUNTS.agent): Promise<bigint> {
    const jobId = await this.createJob(specHash);
    const { offer, signature } = await this.makeOffer(jobId, specHash, { provider });
    await this.acceptOffer(offer, signature);
    await this.fund(jobId, offer.price);
    return jobId;
  }

  async submit(
    jobId: bigint,
    deliverable: Hex32,
    provider: Address = LOCAL_ACCOUNTS.agent,
  ): Promise<Receipt> {
    return this.send(provider, {
      address: this.deployment.commerce,
      abi: agenticCommerceAbi,
      functionName: "submit",
      args: [jobId, deliverable, "0x"],
    });
  }

  /** Locks and opens the vote of the only verifier. */
  async vote(jobId: bigint, verdict: VoteVerdict, resultHash: Hex32): Promise<void> {
    const { court } = this.deployment;
    const from = LOCAL_ACCOUNTS.verifier;
    const args = [jobId, COURT_VERDICTS.indexOf(verdict), resultHash, SALT] as const;
    const commitment = await this.client.readContract({
      address: court,
      abi: verificationCourtAbi,
      functionName: "commitmentOf",
      args: [jobId, from, args[1], resultHash, SALT],
    });
    const call = { address: court, abi: verificationCourtAbi };
    await this.send(from, { ...call, functionName: "commit", args: [jobId, commitment] });
    await this.send(from, { ...call, functionName: "reveal", args });
  }

  async finalize(jobId: bigint, from: Address = LOCAL_ACCOUNTS.stranger): Promise<Receipt> {
    return this.send(from, {
      address: this.deployment.court,
      abi: verificationCourtAbi,
      functionName: "finalize",
      args: [jobId],
    });
  }
}
