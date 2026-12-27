import { marketHookAbi } from "@payonpass/shared";
import type { Database } from "@payonpass/shared/db";
import {
  type ChainClient,
  type Deployment,
  type Logger,
  VIEM_CHAINS,
} from "@payonpass/shared/node";
import {
  BaseError,
  createWalletClient,
  type Hex,
  http,
  keccak256,
  type LocalAccount,
  parseTransaction,
  type TransactionSerializableEIP1559,
  TransactionReceiptNotFoundError,
} from "viem";

import { type Action, dueAction, encodeAction, ROUND } from "./actions.ts";

/** How long to wait for a transaction to be mined before it is sent again, first as it is. */
const RESEND_AFTER_SECONDS = 10;
/** And then with a higher fee. */
const REPLACE_AFTER_SECONDS = 60;
/** What nodes answer to a transaction they have already. */
const ALREADY_THERE = /already known|already imported|nonce too low/i;
/** Any fixed number. Whoever holds this database lock is the active keeper. */
const KEEPER_LOCK = 8_183_002;

interface OutboxRow {
  idempotency_key: string;
  job_id: bigint;
  action: Action;
  status: "planned" | "sent" | "confirmed" | "obsolete";
  nonce: bigint | null;
  tx_hashes: Hex[];
  raw_tx: Hex | null;
  attempts: number;
  age_seconds: number;
}

export interface KeeperOptions {
  sql: Database;
  client: ChainClient;
  rpcUrl: string;
  deployment: Deployment;
  account: LocalAccount;
  log: Logger;
  resendAfterSeconds?: number;
  replaceAfterSeconds?: number;
}

/**
 * Sends the transactions that move a job along when nobody else does.
 *
 * The order is always: write down the intent, sign, store the signed transaction, and only then send it.
 * After a crash the same bytes are sent again, so there is never a second transaction for one intent. The
 * contracts would refuse it anyway.
 */
export class Keeper {
  readonly #sql: Database;
  readonly #client: ChainClient;
  readonly #deployment: Deployment;
  readonly #account: LocalAccount;
  readonly #wallet;
  readonly #log: Logger;
  readonly #resendAfter: number;
  readonly #replaceAfter: number;

  constructor(options: KeeperOptions) {
    this.#resendAfter = options.resendAfterSeconds ?? RESEND_AFTER_SECONDS;
    this.#replaceAfter = options.replaceAfterSeconds ?? REPLACE_AFTER_SECONDS;
    this.#sql = options.sql;
    this.#client = options.client;
    this.#deployment = options.deployment;
    this.#account = options.account;
    this.#log = options.log;
    this.#wallet = createWalletClient({
      account: options.account,
      chain: VIEM_CHAINS[options.deployment.chainId],
      transport: http(options.rpcUrl),
    });
  }

  /** Runs `work` only if no other keeper is active on this database. */
  async asOnlyKeeper(work: () => Promise<void>): Promise<boolean> {
    const connection = await this.#sql.reserve();
    try {
      const [row] = await connection<{ held: boolean }[]>`
        select pg_try_advisory_lock(${KEEPER_LOCK}) as held`;
      if (!row?.held) return false;
      try {
        await work();
      } finally {
        await connection`select pg_advisory_unlock(${KEEPER_LOCK})`;
      }
      return true;
    } finally {
      connection.release();
    }
  }

  /** One step: look after the transaction in flight, or plan and send the next one. */
  async turn(): Promise<void> {
    const [inFlight] = await this.#rows("sent");
    if (inFlight) {
      await this.#follow(inFlight);
      return;
    }
    await this.#plan();
    const [next] = await this.#rows("planned");
    if (next) await this.#send(next);
  }

  #rows(status: OutboxRow["status"]): Promise<OutboxRow[]> {
    return this.#sql<OutboxRow[]>`
      select *, extract(epoch from now() - updated_at)::float8 as age_seconds from tx_outbox
      where chain_id = ${this.#deployment.chainId} and status = ${status} and not_before <= now()
      order by not_before, created_at limit 1`;
  }

  /** Writes down every action that is due. A key that exists is only revived if the chain needs it again. */
  async #plan(): Promise<void> {
    const { chainId } = this.#deployment;
    const { timestamp } = await this.#client.getBlock({ blockTag: "latest" });
    // The hook closes submissions a fixed time before expiry. Jobs before that point need nothing.
    const candidates = await this.#sql<{ job_id: bigint }[]>`
      select job_id from jobs
      where chain_id = ${chainId} and (
        court_state in ('commit', 'reveal')
        or (acp_state = 'funded' and expired_at - ${await this.#settlementWindow()} < ${timestamp})
        or (acp_state = 'submitted' and expired_at <= ${timestamp})
        or (acp_state in ('rejected', 'expired') and prepaid > 0)
      )
      order by job_id`;
    for (const { job_id: jobId } of candidates) {
      const action = await dueAction(this.#client, this.#deployment, jobId);
      if (!action) continue;
      const planned = await this.#sql`
        insert into tx_outbox (idempotency_key, chain_id, job_id, action, round, status)
        values (${`${jobId}:${action}:${ROUND}`}, ${chainId}, ${jobId}, ${action}, ${ROUND}, 'planned')
        on conflict (idempotency_key) do update
          set status = 'planned', nonce = null, raw_tx = null, tx_hashes = '{}', updated_at = now()
          -- Confirmed, yet the chain still needs it: a reorg took the transaction away.
          where tx_outbox.status in ('confirmed', 'obsolete')
        returning attempts`;
      if (planned.length > 0) this.#log.info({ jobId: jobId.toString(), action }, "planned");
    }
  }

  #window: Promise<bigint> | undefined;
  #settlementWindow(): Promise<bigint> {
    this.#window ??= this.#client.readContract({
      address: this.#deployment.marketHook,
      abi: marketHookAbi,
      functionName: "settlementWindow",
    });
    return this.#window;
  }

  /** Signs and sends a planned action, if the chain still needs it. */
  async #send(row: OutboxRow): Promise<void> {
    if ((await dueAction(this.#client, this.#deployment, row.job_id)) !== row.action) {
      await this.#finish(row, "obsolete", "somebody else did it");
      return;
    }
    let request;
    try {
      request = await this.#wallet.prepareTransactionRequest({
        ...encodeAction(this.#deployment, row.action, row.job_id),
        type: "eip1559",
        // Nothing of ours is in flight here, so the mined count is the next free nonce.
        nonce: await this.#client.getTransactionCount({ address: this.#account.address }),
      });
    } catch (error) {
      // For example a call that would revert, or an account without gas money.
      await this.#sql`
        update tx_outbox set last_error = ${reasonOf(error)}, attempts = attempts + 1,
          not_before = now() + least(attempts + 1, 30) * interval '10 seconds'
        where idempotency_key = ${row.idempotency_key}`;
      this.#log.error({ key: row.idempotency_key, reason: reasonOf(error) }, "cannot be sent now");
      return;
    }
    await this.#signAndSend(row, request);
  }

  /** The same transaction with a higher fee. Both have one nonce, so only one of them can be mined. */
  async #replace(row: OutboxRow, rawTx: Hex): Promise<void> {
    const {
      to,
      data,
      gas,
      nonce,
      maxFeePerGas = 0n,
      maxPriorityFeePerGas = 0n,
    } = parseTransaction(rawTx);
    const now = await this.#client.estimateFeesPerGas();
    // Nodes refuse a replacement that does not pay at least 10% more.
    const raise = (old: bigint, wanted: bigint) => {
      const least = (old * 5n) / 4n + 1n;
      return least > wanted ? least : wanted;
    };
    await this.#signAndSend(row, {
      type: "eip1559",
      chainId: this.#deployment.chainId,
      to,
      data,
      gas,
      nonce,
      maxFeePerGas: raise(maxFeePerGas, now.maxFeePerGas),
      maxPriorityFeePerGas: raise(maxPriorityFeePerGas, now.maxPriorityFeePerGas),
    });
  }

  async #signAndSend(row: OutboxRow, request: TransactionSerializableEIP1559): Promise<void> {
    const rawTx = await this.#account.signTransaction(request);
    const txHash = keccak256(rawTx);
    await this.#sql`
      update tx_outbox set
        status = 'sent', nonce = ${request.nonce ?? 0}, raw_tx = ${rawTx},
        tx_hashes = tx_hashes || ${txHash}::text, attempts = attempts + 1, updated_at = now()
      where idempotency_key = ${row.idempotency_key}`;
    this.#log.info({ key: row.idempotency_key, txHash, nonce: request.nonce }, "sending");
    await this.#broadcast(row, rawTx);
  }

  async #broadcast(row: OutboxRow, rawTx: Hex): Promise<void> {
    try {
      await this.#client.sendRawTransaction({ serializedTransaction: rawTx });
    } catch (error) {
      const reason = reasonOf(error);
      if (ALREADY_THERE.test(reason)) return;
      // Not fatal: it stays stored and is sent again until it is mined.
      await this.#sql`
        update tx_outbox set last_error = ${reason} where idempotency_key = ${row.idempotency_key}`;
      this.#log.warn({ key: row.idempotency_key, reason }, "the node did not take the transaction");
    }
  }

  /** Finds out what became of a transaction that was sent. */
  async #follow(row: OutboxRow): Promise<void> {
    for (const hash of row.tx_hashes) {
      const receipt = await this.#client.getTransactionReceipt({ hash }).catch((error: unknown) => {
        if (error instanceof TransactionReceiptNotFoundError) return null;
        throw error;
      });
      if (!receipt) continue;
      if (receipt.status === "success") {
        await this.#finish(row, "confirmed", null);
        this.#log.info({ key: row.idempotency_key, txHash: hash }, "confirmed");
      } else {
        // Usually somebody else was faster. If the action is still due, it is planned again.
        await this.#finish(row, "obsolete", `reverted in ${hash}`);
        this.#log.warn({ key: row.idempotency_key, txHash: hash }, "reverted");
      }
      return;
    }
    const used = await this.#client.getTransactionCount({ address: this.#account.address });
    if (row.nonce !== null && BigInt(used) > row.nonce) {
      // Another transaction of this account took the nonce, so ours can never be mined.
      await this.#finish(row, "obsolete", "the nonce was used by another transaction");
      return;
    }
    if (!row.raw_tx) return;
    if (row.age_seconds >= this.#replaceAfter) await this.#replace(row, row.raw_tx);
    else if (row.age_seconds >= this.#resendAfter) await this.#broadcast(row, row.raw_tx);
  }

  async #finish(
    row: OutboxRow,
    status: "confirmed" | "obsolete",
    note: string | null,
  ): Promise<void> {
    await this.#sql`
      update tx_outbox set status = ${status}, last_error = ${note}, updated_at = now()
      where idempotency_key = ${row.idempotency_key}`;
  }
}

function reasonOf(error: unknown): string {
  if (error instanceof BaseError) return error.details || error.shortMessage;
  return error instanceof Error ? error.message.slice(0, 500) : String(error);
}
