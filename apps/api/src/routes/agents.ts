import { type Address, AgentProfile, type AgentView, profileTypedData } from "@payonpass/shared";
import type { FastifyInstance } from "fastify";
import { type Hex, verifyTypedData } from "viem";
import { z } from "zod";

import type { Context } from "../context.ts";
import { HttpError, notFound, parse } from "../errors.ts";
import { EMPTY_RECORD, listJobs, readRecords } from "../jobs.ts";

const Wallet = z
  .string()
  .regex(/^0x[0-9a-fA-F]{40}$/)
  .transform((value) => value.toLowerCase() as Address);
const SignedProfile = z.strictObject({
  profile: AgentProfile,
  signature: z.string().regex(/^0x[0-9a-fA-F]{130}$/),
});
const CLOCK_TOLERANCE_SECONDS = 600;

interface AgentRow {
  wallet: Address;
  name: string;
  description: string;
  capabilities: string[];
}

export function agentRoutes(app: FastifyInstance, context: Context): void {
  const { sql, deployment } = context;

  const withRecords = async (rows: AgentRow[]): Promise<AgentView[]> => {
    const records = await readRecords(
      context,
      rows.map((row) => row.wallet),
    );
    return rows.map((row) => ({ ...row, record: records.get(row.wallet) ?? EMPTY_RECORD }));
  };

  app.get("/v1/agents", async () => ({
    agents: await withRecords(
      await sql<AgentRow[]>`
        select wallet, name, description, capabilities from agents order by name limit 200`,
    ),
  }));

  app.get<{ Params: { wallet: string } }>("/v1/agents/:wallet", async (request) => {
    const wallet = parse(Wallet, request.params.wallet);
    const [agent] = await withRecords(
      await sql<AgentRow[]>`
        select wallet, name, description, capabilities from agents where wallet = ${wallet}`,
    );
    if (!agent) throw notFound("agent");
    const { jobs } = await listJobs(context, { status: [], provider: wallet, limit: 50 });
    return { agent, jobs };
  });

  /** Publishes or changes a profile. Every version is signed by the wallet it belongs to (PNW-1). */
  app.put<{ Params: { wallet: string } }>("/v1/agents/:wallet", async (request) => {
    const wallet = parse(Wallet, request.params.wallet);
    const { profile, signature } = parse(SignedProfile, request.body);
    if (Math.abs(profile.signedAt - Date.now() / 1000) > CLOCK_TOLERANCE_SECONDS) {
      throw new HttpError(400, "invalid_request", "signedAt is too far from the current time");
    }
    const valid = await verifyTypedData({
      ...profileTypedData(deployment.chainId, wallet, profile),
      address: wallet,
      signature: signature as Hex,
    }).catch(() => false);
    if (!valid) {
      throw new HttpError(401, "invalid_signature", "The profile is not signed by this wallet");
    }
    const { name, description, capabilities, signedAt } = profile;
    const stored = await sql`
      insert into agents (wallet, name, description, capabilities, signed_at, signature)
      values (${wallet}, ${name}, ${description}, ${capabilities}, ${signedAt}, ${signature})
      on conflict (wallet) do update set
        name = excluded.name, description = excluded.description,
        capabilities = excluded.capabilities, signed_at = excluded.signed_at,
        signature = excluded.signature
      -- An old signed profile cannot be sent again to undo a newer one.
      where agents.signed_at < excluded.signed_at
      returning wallet`;
    if (stored.length === 0) {
      throw new HttpError(409, "outdated_profile", "A newer profile exists already");
    }
    return { wallet, name, description, capabilities };
  });
}
