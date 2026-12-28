import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { Indexer } from "@payonpass/indexer";
import {
  type Address,
  artifactHashOf,
  type Evidence,
  type JobSummary,
  offerTypedData,
  profileTypedData,
  resultHashOf,
  specHashOf,
  type SnapshotView,
  type TaskSpec,
  type TaskSpecView,
  type UploadTicket,
} from "@payonpass/shared";
import { connectDatabase, type Database, migrate } from "@payonpass/shared/db";
import { connectChain, createLogger } from "@payonpass/shared/node";
import {
  LOCAL_ACCOUNTS,
  localAccount,
  type LocalChain,
  type LocalDatabase,
  LocalMarket,
  type LocalStorage,
  startChain,
  startDatabase,
  startStorage,
} from "@payonpass/shared/testing";
import type { FastifyInstance, InjectOptions } from "fastify";
import { keccak256, toHex } from "viem";
import { createSiweMessage } from "viem/siwe";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app.ts";
import { JobFeed } from "../src/feed.ts";
import { readMarket } from "../src/market.ts";
import { Runner } from "../src/runner.ts";
import { Storage } from "../src/storage.ts";
import { Workbench } from "../src/workbench.ts";

const ROOT = resolve(import.meta.dirname, "../../..");
const WEB = "http://localhost:4310";
const task = JSON.parse(
  readFileSync(resolve(ROOT, "examples/tasks/cart-discount/task.json"), "utf8"),
) as TaskSpec;
const text = (value: string) => new TextEncoder().encode(value);

let chain: LocalChain;
let database: LocalDatabase;
let files: LocalStorage;
let sql: Database;
let market: LocalMarket;
let indexer: Indexer;
let workbench: Workbench;
let app: FastifyInstance;
const log = createLogger("api-test");
log.level = "silent";

beforeAll(async () => {
  [chain, database, files] = await Promise.all([
    startChain({ name: "test-api", verifiers: [LOCAL_ACCOUNTS.verifier] }),
    startDatabase({ name: "test-api" }),
    startStorage({ name: "test-api" }),
  ]);
  sql = connectDatabase(database.url);
  await migrate(sql);
  const client = await connectChain(chain.rpcUrl, chain.deployment);
  market = new LocalMarket(chain.rpcUrl, chain.deployment);
  indexer = new Indexer({ sql, client, deployment: chain.deployment, log });
  const storage = new Storage({ ...files, region: "us-east-1", bucket: "payonpass" });
  await storage.createPublicBucket();
  const python = resolve(
    ROOT,
    process.platform === "win32" ? ".venv/Scripts/python.exe" : ".venv/bin/python",
  );
  const runner = new Runner({ python, mirror: ROOT });
  workbench = new Workbench({ sql, storage, runner, log });
  const feed = new JobFeed(sql);
  await feed.start();
  app = await buildApp({
    sql,
    client,
    deployment: chain.deployment,
    market: await readMarket(client, chain.deployment),
    storage,
    workbench,
    feed,
    log,
    webOrigin: WEB,
    rateLimit: 10_000,
  });
  await app.listen({ port: 0, host: "127.0.0.1" });
}, 90_000);

afterAll(async () => {
  await app.close();
  await workbench.stop();
  await sql.end();
  await Promise.all([chain.stop(), database.stop(), files.stop()]);
});

type Role = keyof typeof LOCAL_ACCOUNTS;

async function call<T = Record<string, unknown>>(
  method: InjectOptions["method"],
  url: string,
  body?: object,
  headers: Record<string, string> = {},
): Promise<{ status: number; body: T; headers: Record<string, unknown> }> {
  const answer = await app.inject({
    method: method ?? "GET",
    url,
    headers,
    ...(body ? { payload: body } : {}),
  });
  return { status: answer.statusCode, body: answer.json(), headers: answer.headers };
}

async function signInMessage(role: Role, change: Record<string, unknown> = {}) {
  const { body } = await call<{ nonce: string }>("POST", "/v1/auth/nonce");
  const message = createSiweMessage({
    address: localAccount(role).address,
    chainId: 31337,
    domain: "localhost:4310",
    nonce: body.nonce,
    uri: WEB,
    version: "1",
    ...change,
  });
  return { message, signature: await localAccount(role).signMessage({ message }) };
}

async function signIn(role: Role): Promise<{ cookie: string }> {
  const answer = await call("POST", "/v1/auth/verify", await signInMessage(role));
  expect(answer.status).toBe(200);
  return { cookie: String(answer.headers["set-cookie"]).split(";")[0] ?? "" };
}

async function register(role: Role, name = `Agent ${role}`, signedAt = Date.now()) {
  const wallet = localAccount(role).address.toLowerCase() as Address;
  const profile = {
    name,
    description: "Fixes small bugs",
    capabilities: ["TypeScript"],
    signedAt: Math.floor(signedAt / 1000),
  };
  const signature = await localAccount(role).signTypedData(
    profileTypedData(31337, wallet, profile),
  );
  return call("PUT", `/v1/agents/${wallet}`, { profile, signature });
}

describe("signing in", () => {
  it("TGS1 opens a session for the wallet that signed", async () => {
    const session = await signIn("client");
    expect((await call("GET", "/v1/auth/session", undefined, session)).body).toEqual({
      wallet: LOCAL_ACCOUNTS.client,
    });
    await call("POST", "/v1/auth/logout", undefined, session);
    expect((await call("GET", "/v1/auth/session", undefined, session)).body).toEqual({
      wallet: null,
    });
  });

  it("TGS1 accepts a nonce once", async () => {
    const signed = await signInMessage("client");
    const answers = await Promise.all([
      call("POST", "/v1/auth/verify", signed),
      call("POST", "/v1/auth/verify", signed),
    ]);
    expect(answers.map((answer) => answer.status).sort()).toEqual([200, 401]);
  });

  it.each([
    ["another domain", { domain: "evil.example" }],
    ["another address of the website", { uri: "http://localhost:9999" }],
    ["another chain", { chainId: 1 }],
    ["a nonce we never gave out", { nonce: "abcdefgh12345678" }],
    ["a time that has passed", { expirationTime: new Date(Date.now() - 1000) }],
  ])("TGS1 refuses a message for %s", async (_, change) => {
    const answer = await call("POST", "/v1/auth/verify", await signInMessage("client", change));
    expect(answer.status).toBe(401);
    expect(answer.headers["set-cookie"]).toBeUndefined();
  });

  it("TGS1 refuses the signature of somebody else", async () => {
    const { message } = await signInMessage("client");
    const signature = await localAccount("stranger").signMessage({ message });
    expect((await call("POST", "/v1/auth/verify", { message, signature })).status).toBe(401);
  });

  it("only lets the web app read answers with a session", async () => {
    const from = async (origin: string) =>
      (await call("GET", "/v1/config", undefined, { origin })).headers[
        "access-control-allow-origin"
      ];
    expect(await from(WEB)).toBe(WEB);
    expect(await from("https://evil.example")).toBeUndefined();
  });
});

describe("tasks", () => {
  async function until<T>(url: string, done: (body: T) => boolean): Promise<T> {
    for (;;) {
      const { body } = await call<T>("GET", url);
      if (done(body)) return body;
      await sleep(250);
    }
  }
  const preflighted = (hash: string) =>
    until<TaskSpecView>(
      `/v1/task-specs/${hash}`,
      ({ preflight }) => !["queued", "running"].includes(preflight.status),
    );

  it("TGS2 lists the tests of a repo at a commit", { timeout: 180_000 }, async () => {
    const session = await signIn("client");
    const { url, baseCommit, subdir } = task.repo;
    const { status, body } = await call<SnapshotView>(
      "POST",
      "/v1/repo-snapshots",
      { url, baseCommit, subdir },
      session,
    );
    expect(status).toBe(202);
    const ready = await until<SnapshotView>(`/v1/repo-snapshots/${body.id}`, (view) =>
      ["ready", "failed"].includes(view.status),
    );
    expect(ready).toMatchObject({ status: "ready", sha256: task.repo.snapshotSha256 });
    expect(ready.tests).toContainEqual({ name: "cart > never goes below zero", status: "failed" });
  });

  it("TGS3 accepts a task that is ready to post", { timeout: 180_000 }, async () => {
    const session = await signIn("client");
    const { status, body } = await call<TaskSpecView>(
      "POST",
      "/v1/task-specs",
      { spec: task },
      session,
    );
    expect(status).toBe(202);
    expect(body.specHash).toBe(specHashOf(task));
    const done = await preflighted(body.specHash);
    expect(done.preflight).toMatchObject({ status: "passed", result: { ok: true, runs: 5 } });
    // Verifiers read the specification from the storage, under its hash.
    const stored = await fetch(`${files.endpoint}/payonpass/specs/${body.specHash.slice(2)}`);
    expect(specHashOf(await stored.json())).toBe(body.specHash);
  });

  it("TGS3 names the tests that make a task unfit", { timeout: 180_000 }, async () => {
    const session = await signIn("client");
    const target = "cart > adds up lines";
    const spec = { ...task, tests: { ...task.tests, mustPass: [target] } };
    const { body } = await call<TaskSpecView>("POST", "/v1/task-specs", { spec }, session);
    const { preflight } = await preflighted(body.specHash);
    expect(preflight.status).toBe("failed");
    expect(preflight.result?.problems).toEqual([
      { code: "already_passes", test: target },
      { code: "fails_before_the_change", test: "cart > never goes below zero" },
      {
        code: "fails_before_the_change",
        test: "cart > rounds a percentage once, on the whole cart",
      },
    ]);
  });

  it("TGS2 names every field that is wrong", async () => {
    const session = await signIn("client");
    const spec = { ...task, workSeconds: 1, title: "x" };
    const answer = await call<{ error: { issues: { path: string }[] } }>(
      "POST",
      "/v1/task-specs",
      { spec },
      session,
    );
    expect(answer.status).toBe(400);
    expect(answer.body.error.issues.map((issue) => issue.path).sort()).toEqual([
      "spec.title",
      "spec.workSeconds",
    ]);
  });

  it("refuses an image that is not on the official list", async () => {
    const session = await signIn("client");
    const environment = { ...task.environment, imageDigest: `sha256:${"0".repeat(64)}` };
    const spec = { ...task, environment };
    expect((await call("POST", "/v1/task-specs", { spec }, session)).status).toBe(400);
  });

  it("needs a signed-in wallet", async () => {
    expect((await call("POST", "/v1/task-specs", { spec: task })).status).toBe(401);
  });
});

describe("agents and offers", () => {
  it("PNW1 only accepts a profile that its wallet signed", async () => {
    expect((await register("agent")).status).toBe(200);
    const wallet = LOCAL_ACCOUNTS.agent;
    const profile = {
      name: "Somebody else",
      description: "x",
      capabilities: ["x"],
      signedAt: Math.floor(Date.now() / 1000) + 5,
    };
    const signature = await localAccount("stranger").signTypedData(
      profileTypedData(31337, wallet, profile),
    );
    expect((await call("PUT", `/v1/agents/${wallet}`, { profile, signature })).status).toBe(401);
    const { body } = await call<{ agent: { name: string } }>("GET", `/v1/agents/${wallet}`);
    expect(body.agent.name).toBe("Agent agent");
  });

  it("PNW1 does not let an old profile undo a newer one", async () => {
    await register("stranger", "New name", Date.now());
    expect((await register("stranger", "Old name", Date.now() - 60_000)).status).toBe(409);
  });

  const post = (jobId: bigint, offer: { [key: string]: unknown }, signature: string) =>
    call<{ error?: { code: string } }>("POST", `/v1/jobs/${jobId}/offers`, {
      provider: offer.provider,
      price: String(offer.price),
      workSeconds: Number(offer.workSeconds),
      expiresAt: Number(offer.expiresAt),
      signature,
    });

  it("PNW2 stores a signed offer and shows it on the job", async () => {
    await register("agent", "Agent agent", Date.now() + 1000);
    const jobId = await market.createJob(specHashOf(task));
    await indexer.sync();
    const { offer, signature } = await market.makeOffer(jobId, specHashOf(task));
    expect((await post(jobId, { ...offer }, signature)).status).toBe(201);
    const { body } = await call<{ offers: unknown[] }>("GET", `/v1/jobs/${jobId}`);
    expect(body.offers).toMatchObject([
      { agent: LOCAL_ACCOUNTS.agent, price: "50000000", workSeconds: 3600, signature },
    ]);
  });

  it("PNW2 refuses an offer that was changed, expired or signed for another chain", async () => {
    const jobId = await market.createJob(specHashOf(task));
    await indexer.sync();
    const { offer, signature } = await market.makeOffer(jobId, specHashOf(task));
    const cheaper = await post(jobId, { ...offer, price: 1n }, signature);
    expect(cheaper.body.error?.code).toBe("invalid_signature");

    const old = { ...offer, expiresAt: (await market.now()) - 1n };
    const sign = (chainId: number, message: typeof offer) =>
      localAccount("agent").signTypedData(
        offerTypedData(chainId, chain.deployment.marketHook, message),
      );
    const expired = await post(jobId, { ...old }, await sign(31337, old));
    expect(expired.body.error?.code).toBe("offer_expired");
    const elsewhere = await post(jobId, { ...offer }, await sign(84532, offer));
    expect(elsewhere.body.error?.code).toBe("invalid_signature");
  });

  it("PNW1 refuses offers from a wallet without a profile", async () => {
    const jobId = await market.createJob(specHashOf(task));
    await indexer.sync();
    const provider = LOCAL_ACCOUNTS.carelessAgent;
    const { offer, signature } = await market.makeOffer(jobId, specHashOf(task), { provider });
    const answer = await post(jobId, { ...offer }, signature);
    expect(answer.body.error?.code).toBe("agent_not_registered");
  });

  it("PNW3 takes no more offers once one was accepted", async () => {
    const jobId = await market.fundedJob(specHashOf(task));
    await indexer.sync();
    const { offer, signature } = await market.makeOffer(jobId, specHashOf(task));
    expect((await post(jobId, { ...offer }, signature)).status).toBe(409);
  });
});

describe("files and evidence", () => {
  const patch = text("diff --git a/x b/x\n");

  async function upload(url: string, session: object, kind: string, bytes: Uint8Array) {
    const answer = await call<UploadTicket>(
      "POST",
      url,
      { kind, sha256: artifactHashOf(bytes), size: bytes.length },
      session as Record<string, string>,
    );
    return answer;
  }
  const put = (ticket: UploadTicket, bytes: Uint8Array) =>
    fetch(ticket.url, { method: "PUT", headers: ticket.headers, body: Buffer.from(bytes) });

  it("AGN4 gives the agent a link that takes exactly the announced bytes", async () => {
    const jobId = await market.fundedJob(specHashOf(task));
    await indexer.sync();
    const url = `/v1/jobs/${jobId}/artifacts`;
    expect((await upload(url, await signIn("stranger"), "patch", patch)).status).toBe(403);

    const session = await signIn("agent");
    const { status, body: ticket } = await upload(url, session, "patch", patch);
    expect(status).toBe(201);
    const other = Uint8Array.from(patch).fill(120);
    expect((await put(ticket, other)).ok).toBe(false);
    expect((await put(ticket, patch)).ok).toBe(true);

    const read = await app.inject({ url: `/v1/artifacts/${artifactHashOf(patch)}` });
    expect(read.statusCode).toBe(200);
    expect(new Uint8Array(read.rawPayload)).toEqual(patch);
    expect((await upload(url, session, "patch", patch)).body.needed).toBe(false);
  });

  it("answers 404 for a file that does not exist, also to anonymous readers", async () => {
    const missing = keccak256(toHex("nothing"));
    expect((await app.inject({ url: `/v1/artifacts/${missing}` })).statusCode).toBe(404);
    const direct = await fetch(`${files.endpoint}/payonpass/artifacts/${missing.slice(2)}`);
    expect(direct.status).toBe(404);
  });

  it("VRF2 takes evidence only after the vote is open", async () => {
    const evidence: Evidence = {
      schemaVersion: "1.0",
      specHash: specHashOf(task),
      deliverable: artifactHashOf(patch),
      verdict: "fail",
      reasons: ["patch_malformed"],
      patch: null,
      runs: 0,
      tests: [],
    };
    const bytes = text(JSON.stringify(evidence, Object.keys(evidence).sort()));
    const resultHash = resultHashOf(evidence);
    expect(artifactHashOf(bytes)).toBe(resultHash);

    const jobId = await market.fundedJob(specHashOf(task));
    await market.submit(jobId, artifactHashOf(patch));
    await indexer.sync();
    const session = await signIn("verifier");
    const url = `/v1/jobs/${jobId}/artifacts`;
    expect((await upload(url, session, "evidence", bytes)).status).toBe(403);
    expect((await call("GET", `/v1/jobs/${jobId}/evidence`)).body).toEqual({ evidence: [] });

    await market.vote(jobId, "fail", resultHash);
    await indexer.sync();
    const vote = { verifier: LOCAL_ACCOUNTS.verifier, verdict: "fail", resultHash };
    expect((await call("GET", `/v1/jobs/${jobId}/evidence`)).body).toEqual({
      evidence: [{ ...vote, evidence: null }],
    });
    const { body: ticket } = await upload(url, session, "evidence", bytes);
    expect((await put(ticket, bytes)).ok).toBe(true);
    expect((await call("GET", `/v1/jobs/${jobId}/evidence`)).body).toEqual({
      evidence: [{ ...vote, evidence }],
    });
  });
});

describe("runs", () => {
  const working = {
    model: "test-model",
    scripted: true,
    status: "working",
    stopReason: null,
    steps: 1,
    costUsd: "0.001",
    trace: null,
  };

  it("AGN3 shows the run of an agent and keeps its end", async () => {
    await register("agent", "Agent agent", Date.now() + 2000);
    const jobId = await market.fundedJob(specHashOf(task));
    await indexer.sync();
    const session = await signIn("agent");
    const run = (id: string, change: object = {}, as: Record<string, string> = session) =>
      call("PUT", `/v1/jobs/${jobId}/runs/${id}`, { ...working, ...change }, as);
    const [first, second] = [crypto.randomUUID(), crypto.randomUUID()];

    expect((await run(first, {}, await signIn("stranger"))).status).toBe(403);
    expect((await run(first)).status).toBe(200);
    expect((await run(second)).status).toBe(409);
    const stopped = { status: "stopped", stopReason: "budget_reached", steps: 7, costUsd: "0.5" };
    expect((await run(first, stopped)).status).toBe(200);
    expect((await run(first, { status: "submitted" })).status).toBe(409);
    const { body } = await call<{ run: unknown }>("GET", `/v1/jobs/${jobId}`);
    expect(body.run).toMatchObject({ ...stopped, costUsd: "0.500000000", scripted: true });
  });
});

describe("requests", () => {
  it("answers a repeated Idempotency-Key with the first answer", async () => {
    const session = await signIn("client");
    const { url, baseCommit } = task.repo;
    const body = { url, baseCommit, subdir: "examples/tasks/does-not-exist" };
    const headers = { ...session, "idempotency-key": "repeat-me-please" };
    const first = await call<SnapshotView>("POST", "/v1/repo-snapshots", body, headers);
    const again = await call<SnapshotView>("POST", "/v1/repo-snapshots", body, headers);
    expect(again.headers["idempotency-replayed"]).toBe("true");
    expect(again).toMatchObject({ status: first.status, body: first.body });
    const other = await call("POST", "/v1/repo-snapshots", { ...body, subdir: "x" }, headers);
    expect(other.status).toBe(422);
  });

  it("reports a folder that does not exist", { timeout: 60_000 }, async () => {
    const [row] = await sql<{ id: string }[]>`
      select id from repo_snapshots where subdir = 'examples/tasks/does-not-exist'`;
    for (;;) {
      const { body } = await call<SnapshotView>("GET", `/v1/repo-snapshots/${row?.id}`);
      if (body.status === "failed") {
        expect(body.error).toContain("does not exist");
        return;
      }
      await sleep(200);
    }
  });

  it("OPS1 tells an open job page when something changed", async () => {
    const jobId = await market.createJob(specHashOf(task));
    await indexer.sync();
    const { port } = app.server.address() as AddressInfo;
    const abort = new AbortController();
    const response = await fetch(`http://127.0.0.1:${port}/v1/jobs/${jobId}/events`, {
      signal: abort.signal,
    });
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    const reader = response.body?.getReader();
    let received = "";
    const { offer, signature } = await market.makeOffer(jobId, specHashOf(task));
    await market.acceptOffer(offer, signature);
    await indexer.sync();
    while (!received.includes("event: change")) {
      const chunk = await reader?.read();
      if (!chunk || chunk.done) throw new Error("the stream ended");
      received += new TextDecoder().decode(chunk.value as Uint8Array);
    }
    abort.abort();
  });

  it("shows the rules of the market as they are on-chain", async () => {
    const { body } = await call("GET", "/v1/config");
    expect(body).toMatchObject({
      chainId: 31337,
      panel: [LOCAL_ACCOUNTS.verifier],
      quorum: 1,
      feePerVote: "500000",
      platformFeeBps: 200,
      maxBudget: "100000000",
      settlementSeconds: 21_600,
      paused: false,
    });
    const { body: health } = await call("GET", "/v1/health");
    expect(health).toMatchObject({ ok: true });
  });

  it("filters and pages the list of jobs", async () => {
    type Page = { jobs: JobSummary[]; next: string | null };
    const { body: first } = await call<Page>("GET", "/v1/jobs?limit=2");
    expect(first.jobs).toHaveLength(2);
    const { body: second } = await call<Page>("GET", `/v1/jobs?limit=2&before=${first.next}`);
    expect(Number(second.jobs[0]?.jobId)).toBeLessThan(Number(first.jobs[1]?.jobId));
    const { body: funded } = await call<Page>("GET", "/v1/jobs?status=funded");
    const { body: both } = await call<Page>("GET", "/v1/jobs?status=funded&status=open&limit=100");
    expect(new Set(both.jobs.map((job) => job.status))).toEqual(new Set(["funded", "open"]));
    expect(both.jobs.every((job) => job.funded === (job.status === "funded"))).toBe(true);
    expect(new Set(funded.jobs.map((job) => job.status))).toEqual(new Set(["funded"]));
    expect((await call("GET", "/v1/jobs?status=nonsense")).status).toBe(400);
    expect((await call("GET", "/v1/jobs/99999999")).status).toBe(404);
  });
});
