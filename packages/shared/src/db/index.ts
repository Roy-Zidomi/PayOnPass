import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import postgres from "postgres";

const TYPES = { bigint: postgres.BigInt };

/** `int8` columns come back as bigint and `numeric` ones as text, so no amount ever passes through a float. */
export type Database = postgres.Sql<{ bigint: bigint }>;
export type Transaction = postgres.TransactionSql<{ bigint: bigint }>;

export function connectDatabase(url: string, options: { max?: number } = {}): Database {
  return postgres(url, { max: options.max ?? 10, types: TYPES, onnotice: () => {} });
}

const MIGRATIONS = resolve(import.meta.dirname, "migrations");
/** Any fixed number. It keeps two services that start together from migrating at the same time. */
const MIGRATION_LOCK = 8_183_001;

/** Applies the migrations that are missing, in order of their names. Safe to call from every service. */
export async function migrate(sql: Database): Promise<string[]> {
  const files = readdirSync(MIGRATIONS)
    .filter((name) => name.endsWith(".sql"))
    .sort();
  return sql.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(${MIGRATION_LOCK})`;
    await tx`
      create table if not exists schema_migrations (
        name text primary key,
        applied_at timestamptz not null default now()
      )`;
    const done = new Set(
      (await tx`select name from schema_migrations`).map((row) => String(row.name)),
    );
    const missing = files.filter((name) => !done.has(name));
    for (const name of missing) {
      await tx.unsafe(readFileSync(resolve(MIGRATIONS, name), "utf8")).simple();
      await tx`insert into schema_migrations (name) values (${name})`;
    }
    return missing;
  });
}

/** Channel on which the indexer and the API announce that something about a job has changed. */
export const JOB_CHANNEL = "job_changed";
