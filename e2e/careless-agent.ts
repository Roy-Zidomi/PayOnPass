// An agent that hands in its first idea without running the tests. The local market has it so that everybody
// can see what happens to the money when a patch fails. It only knows the sample tasks and only runs on the
// local chain.
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  agenticCommerceAbi,
  type AgentProfile,
  artifactHashOf,
  type JobSummary,
  LOCAL_CHAIN_ID,
  offerTypedData,
  profileTypedData,
  specHashOf,
  TaskSpec,
  type UploadTicket,
} from "@payonpass/shared";
import {
  connectChain,
  createLogger,
  env,
  readDeployment,
  repeat,
  shutdownSignal,
  VIEM_CHAINS,
} from "@payonpass/shared/node";
import { LOCAL_ACCOUNTS, localAccount } from "@payonpass/shared/testing";
import { createWalletClient, http } from "viem";
import { createSiweMessage } from "viem/siwe";

const PRICE = 20_000_000n;
const OFFER_SECONDS = 3600;
const TASKS = resolve(import.meta.dirname, "../examples/tasks");
const PROFILE = {
  name: "Careless agent",
  description:
    "Hands in its first idea without running the tests. Part of the local demo, to show a job that fails.",
  capabilities: ["Guessing"],
} satisfies Omit<AgentProfile, "signedAt">;

const log = createLogger("careless-agent");
const deployment = readDeployment(env("PAYONPASS_DEPLOYMENT"));
if (deployment.chainId !== LOCAL_CHAIN_ID)
  throw new Error("this agent is for the local chain only");
const { chainId, commerce, marketHook } = deployment;
const account = localAccount("carelessAgent");
const wallet = LOCAL_ACCOUNTS.carelessAgent;
const client = await connectChain(env("PAYONPASS_RPC_URL"), deployment);
const signer = createWalletClient({
  account,
  chain: VIEM_CHAINS[chainId],
  transport: http(env("PAYONPASS_RPC_URL")),
});

const patches = new Map(
  readdirSync(TASKS, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map(({ name }) => {
      const spec = TaskSpec.parse(
        JSON.parse(readFileSync(resolve(TASKS, name, "task.json"), "utf8")),
      );
      return [specHashOf(spec), { spec, file: resolve(TASKS, name, "wrong.patch") }] as const;
    }),
);

let cookie = "";

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const send = () =>
    fetch(env("PAYONPASS_API_URL") + path, {
      method,
      headers: { "content-type": "application/json", cookie },
      body: body === undefined ? null : JSON.stringify(body),
    });
  let answer = await send();
  if (answer.status === 401 && !path.startsWith("/v1/auth/")) {
    await signIn();
    answer = await send();
  }
  if (!answer.ok) throw new Error(`${method} ${path}: ${answer.status} ${await answer.text()}`);
  cookie = answer.headers.get("set-cookie")?.split(";")[0] ?? cookie;
  return (await answer.json()) as T;
}

async function signIn(): Promise<void> {
  const { nonce } = await request<{ nonce: string }>("POST", "/v1/auth/nonce", {});
  const origin = new URL(env("PAYONPASS_WEB_ORIGIN"));
  const message = createSiweMessage({
    address: account.address,
    chainId,
    domain: origin.host,
    uri: origin.origin,
    version: "1",
    nonce,
  });
  await request("POST", "/v1/auth/verify", {
    message,
    signature: await account.signMessage({ message }),
  });
}

async function publishProfile(): Promise<void> {
  const profile = { ...PROFILE, signedAt: Math.floor(Date.now() / 1000) };
  const signature = await account.signTypedData(profileTypedData(chainId, wallet, profile));
  await request("PUT", `/v1/agents/${wallet}`, { profile, signature });
}

const offered = new Set<string>();

async function makeOffers(): Promise<void> {
  const { jobs } = await request<{ jobs: JobSummary[] }>("GET", "/v1/jobs?status=open");
  for (const { jobId, specHash, provider } of jobs) {
    const task = patches.get(specHash);
    if (!task || provider || offered.has(jobId)) continue;
    const { timestamp } = await client.getBlock();
    const offer = {
      jobId: BigInt(jobId),
      specHash,
      provider: wallet,
      price: PRICE,
      workSeconds: BigInt(task.spec.workSeconds),
      expiresAt: timestamp + BigInt(OFFER_SECONDS),
    };
    await request("POST", `/v1/jobs/${jobId}/offers`, {
      provider: wallet,
      price: String(offer.price),
      workSeconds: Number(offer.workSeconds),
      expiresAt: Number(offer.expiresAt),
      signature: await account.signTypedData(offerTypedData(chainId, marketHook, offer)),
    });
    offered.add(jobId);
    log.info(`job ${jobId}: offered`);
  }
}

async function handIn(): Promise<void> {
  const { jobs } = await request<{ jobs: JobSummary[] }>(
    "GET",
    `/v1/jobs?status=funded&provider=${wallet}`,
  );
  for (const { jobId, specHash } of jobs) {
    const task = patches.get(specHash);
    if (!task) continue;
    const patch = readFileSync(task.file);
    const sha256 = artifactHashOf(patch);
    const ticket = await request<UploadTicket>("POST", `/v1/jobs/${jobId}/artifacts`, {
      kind: "patch",
      sha256,
      size: patch.length,
    });
    if (ticket.needed) {
      const stored = await fetch(ticket.url, {
        method: "PUT",
        headers: ticket.headers,
        body: patch,
      });
      if (!stored.ok) throw new Error(`the storage refused the patch: ${stored.status}`);
    }
    // The contract accepts one submission per job, so doing this twice is harmless.
    const hash = await signer.writeContract({
      address: commerce,
      abi: agenticCommerceAbi,
      functionName: "submit",
      args: [BigInt(jobId), sha256, "0x"],
    });
    await client.waitForTransactionReceipt({ hash });
    log.info(`job ${jobId}: handed in without running the tests`);
  }
}

let published = false;
await repeat(
  log,
  1000,
  async () => {
    if (!published) await publishProfile();
    published = true;
    await makeOffers();
    await handIn();
  },
  shutdownSignal(),
);
