// The exit criteria of phase 1 on the local chain: one job that passes, one that fails, and a refund after every
// server is gone. Nothing is mocked. The services are the real ones, and the browser plays the client.
import { readFile } from "node:fs/promises";

import { AxeBuilder } from "@axe-core/playwright";
import { agenticCommerceAbi, artifactHashOf, verificationCourtAbi } from "@payonpass/shared";
import { LOCAL_ACCOUNTS, LocalMarket } from "@payonpass/shared/testing";
import { expect, type Page, test } from "@playwright/test";

import { startStack, waitForUrl } from "../scripts/lib/stack.mjs";

const FIRST_PORT = 4410;
const GOOD_AGENT = "PayOnPass agent";
const CARELESS_AGENT = "Careless agent";
const CART = "Round a cart discount once instead of per item";
const RATE_LIMIT = "Close the double burst at the edge of a rate limit window";

test.describe.configure({ mode: "serial" });

let stack: Awaited<ReturnType<typeof startStack>>;
let market: LocalMarket;
const output: string[] = [];

test.beforeAll(async () => {
  test.setTimeout(180_000);
  stack = await startStack({
    name: "e2e",
    firstPort: FIRST_PORT,
    web: "start",
    onOutput: (name, line) => output.push(`${name.padEnd(14)} ${line}`),
    onExit: (name, code) => output.push(`${name.padEnd(14)} stopped with code ${code}`),
  });
  market = new LocalMarket(stack.chain.rpcUrl, stack.chain.deployment);
  await Promise.all([waitForUrl(`${stack.apiUrl}/v1/health`), waitForUrl(stack.webUrl)]);
});

test.afterEach(() => {
  const { status, expectedStatus } = test.info();
  if (status !== expectedStatus) console.log(output.slice(-60).join("\n"));
});

test.afterAll(async () => {
  test.setTimeout(60_000);
  await stack?.stop();
});

// ------------------------------------------------------------------- Money

type Party = "client" | "agent" | "careless" | "verifier" | "stranger" | "escrow" | "court";

async function balances(): Promise<Record<Party, bigint>> {
  const { client, agent, carelessAgent, verifier, stranger } = LOCAL_ACCOUNTS;
  const { commerce, court } = market.deployment;
  const wallets = {
    client,
    agent,
    careless: carelessAgent,
    verifier,
    stranger,
    escrow: commerce,
    court,
  };
  const entries = Object.entries(wallets).map(
    async ([party, wallet]) => [party, await market.balanceOf(wallet)] as const,
  );
  return Object.fromEntries(await Promise.all(entries)) as Record<Party, bigint>;
}

/** Who has more or less than before, in base units. Everybody else has to be exactly where they were. */
async function expectChanges(
  before: Record<Party, bigint>,
  changes: Partial<Record<Party, bigint>>,
): Promise<void> {
  const after = await balances();
  const all = Object.keys(before) as Party[];
  expect(Object.fromEntries(all.map((party) => [party, after[party] - before[party]]))).toEqual(
    Object.fromEntries(all.map((party) => [party, changes[party] ?? 0n])),
  );
}

// ----------------------------------------------------------------- Browser

async function connect(page: Page, wallet: "Client" | "Somebody else"): Promise<void> {
  await page.getByRole("banner").getByRole("button", { name: "Connect wallet" }).click();
  await page.getByRole("dialog").getByRole("button", { name: wallet }).click();
  await expect(page.getByRole("dialog")).toBeHidden();
}

async function postSample(page: Page, title: string): Promise<bigint> {
  await page.goto("/jobs/new");
  await page.getByRole("radio", { name: title }).check();
  await page.getByRole("button", { name: "Check this task" }).click();
  await expect(page.getByText("The task is ready to be posted")).toBeVisible({ timeout: 60_000 });
  const promise = page.getByText("The contract gets the hash of exactly this task");
  const [specHash] = (await promise.innerText()).match(/0x[0-9a-f]{64}/) ?? [];
  await page.getByRole("button", { name: "Post the task" }).click();
  await page.waitForURL(/\/jobs\/\d+$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(title);
  const jobId = BigInt(new URL(page.url()).pathname.split("/").at(-1) ?? "");
  // TGS-2: the hash on the screen is the one on the chain.
  const onChain = await market.client.readContract({
    address: market.deployment.commerce,
    abi: agenticCommerceAbi,
    functionName: "descriptionOf",
    args: [jobId],
  });
  expect(onChain).toBe(specHash);
  return jobId;
}

async function choose(page: Page, agent: string): Promise<void> {
  const offer = page.getByRole("listitem").filter({ hasText: agent });
  await offer.getByRole("button", { name: "Choose" }).click({ timeout: 30_000 });
}

const pay = (page: Page) => page.getByRole("button", { name: /^Accept and pay/ }).click();

const jobStatus = (page: Page, text: string) =>
  page.getByRole("main").getByRole("status").filter({ hasText: text });

const bar = (page: Page, text: RegExp) => page.getByRole("img", { name: text });

async function expectAccessible(page: Page): Promise<void> {
  // Colors are measured while they change otherwise.
  await page.emulateMedia({ reducedMotion: "reduce" });
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(violations.map(({ id, nodes }) => [id, nodes.map(({ html }) => html)])).toEqual([]);
  // Not compared with the window, because the page leaves room for a scroll bar.
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.body.offsetWidth,
  );
  expect(overflow, "the page must not scroll sideways").toBe(0);
}

// ------------------------------------------------------------------- Tests

test("TGS-2, PNW-3, DNA-3: a patch that passes is paid", async ({ page }) => {
  await page.goto("/");
  await connect(page, "Client");
  const jobId = await postSample(page, CART);
  await choose(page, GOOD_AGENT);
  await page.getByRole("button", { name: "Get 200 test USDC" }).click();
  await expect(page.getByRole("button", { name: /^Accept and pay 50.50/ })).toBeEnabled();

  const before = await balances();
  await pay(page);
  await expect(bar(page, /^50.00 USDC, Locked in the contract/)).toBeVisible({ timeout: 30_000 });
  await expect(jobStatus(page, "Passed, agent paid")).toContainText("Final", { timeout: 90_000 });
  await expectChanges(before, {
    client: -50_500_000n,
    agent: 49_000_000n,
    // Fees are credited, and whoever earned them collects them. So nobody can block a payout.
    escrow: 1_000_000n,
    court: 500_000n,
  });

  await expect(bar(page, /^49.00 USDC, Paid to the agent. Verifiers: pass$/)).toBeVisible();
  const evidence = page.getByRole("table", { name: "Result of each test in each run" });
  await expect(evidence.getByText("passed", { exact: true })).toHaveCount(6 * 3);
  // AGN-1 needs a real model, so a run without one has to say so.
  await expect(page.getByText("This run was scripted.")).toBeVisible();
  await expectAccessible(page);

  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download" }).click();
  const patch = await readFile(await (await download).path());
  const [submission] = await market.client.getContractEvents({
    address: market.deployment.commerce,
    abi: agenticCommerceAbi,
    eventName: "JobSubmitted",
    args: { jobId },
    fromBlock: 0n,
  });
  expect(artifactHashOf(patch)).toBe(submission?.args.deliverable);
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("DNA-2, DNA-3: a patch that fails is refunded", async ({ page }) => {
    await page.goto("/");
    await connect(page, "Client");
    await postSample(page, RATE_LIMIT);
    await choose(page, CARELESS_AGENT);

    const before = await balances();
    await pay(page);
    await expect(jobStatus(page, "Failed, refunded")).toContainText("Final", { timeout: 90_000 });
    // The verifier earns the same as for a pass, and the client bears it (PRD 8.4).
    await expectChanges(before, { client: -500_000n, court: 500_000n });

    await expect(bar(page, /^20.00 USDC, Back with you. Verifiers: fail$/)).toBeVisible();
    await expect(page.getByText("At least one test failed")).toBeVisible();
    await expectAccessible(page);
  });
});

test("TGS-5: a task can be cancelled before it is paid, with the keyboard only", async ({
  page,
}) => {
  await page.goto("/");
  await connect(page, "Client");
  await postSample(page, CART);

  const before = await balances();
  await page.getByRole("button", { name: "Cancel this job" }).focus();
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "Cancel for good" }).focus();
  await page.keyboard.press("Enter");
  await expect(jobStatus(page, "Cancelled")).toContainText("Final", { timeout: 30_000 });
  await expect(page.getByRole("button", { name: "Choose" })).toHaveCount(0);
  await expectChanges(before, {});
});

for (const [size, viewport] of Object.entries({
  desktop: { width: 1440, height: 900 },
  phone: { width: 360, height: 740 },
})) {
  test(`every page is accessible and fits on a ${size}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const pages = {
      "/": "Hand over a failing test. Pay when it passes.",
      "/jobs": "Jobs",
      "/jobs/new": "Post a task",
      "/agents": "Agents",
      [`/agents/${LOCAL_ACCOUNTS.agent}`]: GOOD_AGENT,
      "/nowhere": "There is nothing at this address",
    };
    for (const [path, title] of Object.entries(pages)) {
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(title);
      await expect(page.getByRole("status", { name: /^Loading/ })).toHaveCount(0);
      await expectAccessible(page);
    }
  });
}

test("INV-5, DNA-4: a stranger sends the refund when every server is gone", async ({ page }) => {
  await page.goto("/");
  await connect(page, "Client");
  const jobId = await postSample(page, CART);
  await choose(page, GOOD_AGENT);
  await pay(page);
  await expect(jobStatus(page, "Agent is working")).toBeVisible({ timeout: 30_000 });
  await stack.killServices({ keep: ["web"] });
  const before = await balances();

  // Loading the page again shows what the contract says, without any help from our side.
  await page.reload();
  await expect(page.getByText("The servers of this app do not answer")).toBeVisible();
  await expect(bar(page, /^50.00 USDC, Locked in the contract$/)).toBeVisible();
  await expectAccessible(page);
  await page
    .getByRole("banner")
    .getByLabel(/^Wallet/)
    .click();
  await page.getByRole("button", { name: "Disconnect" }).click();
  await connect(page, "Somebody else");

  // From here on, not even the page has a server.
  await stack.killServices();
  await expect(fetch(stack.webUrl)).rejects.toThrow();
  const claimRefund = {
    address: market.deployment.commerce,
    abi: agenticCommerceAbi,
    functionName: "claimRefund",
    args: [jobId],
  };
  await expect(market.send(LOCAL_ACCOUNTS.stranger, claimRefund)).rejects.toThrow("NotExpiredYet");
  const { expiredAt } = await market.client.readContract({
    ...claimRefund,
    functionName: "getJob",
    args: [jobId],
  });
  await market.warp(Number(BigInt(expiredAt) - (await market.now())));

  await page.getByRole("button", { name: "Send the refund" }).click({ timeout: 45_000 });
  await page.getByRole("button", { name: "Return the fee" }).click({ timeout: 45_000 });
  await expect(page.getByRole("button", { name: "Return the fee" })).toHaveCount(0);
  await expect(bar(page, /^50.00 USDC, Back with the client$/)).toBeVisible();
  await expectChanges(before, { client: 50_500_000n, escrow: -50_000_000n, court: -500_000n });
});

test("DNA-2: a pass and a fail earned the same, and nothing is stuck at the end", async () => {
  const { commerce, court } = market.deployment;
  const before = await balances();
  await market.send(LOCAL_ACCOUNTS.verifier, {
    address: court,
    abi: verificationCourtAbi,
    functionName: "withdraw",
  });
  await market.send(LOCAL_ACCOUNTS.stranger, {
    address: commerce,
    abi: agenticCommerceAbi,
    functionName: "withdrawFees",
  });
  expect(await balances()).toMatchObject({
    verifier: before.verifier + 2n * 500_000n,
    escrow: 0n,
    court: 0n,
  });
});
