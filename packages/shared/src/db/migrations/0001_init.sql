-- Two groups of tables. The chain is the source of truth for the first one, the app for the second.

-- 1. What the chain says --------------------------------------------------------------------------------------
-- Only the indexer writes here. Everything can be deleted and read again from the chain.

create table chain_cursor (
  chain_id integer primary key,
  -- The contracts this database follows. Another deployment needs another database.
  commerce text not null,
  latest bigint not null,
  latest_time bigint not null,
  safe bigint not null,
  finalized bigint not null,
  updated_at timestamptz not null default now()
);

-- Hashes of the blocks that can still disappear.
create table chain_blocks (
  chain_id integer not null,
  number bigint not null,
  hash text not null,
  primary key (chain_id, number)
);

create table chain_events (
  chain_id integer not null,
  block_hash text not null,
  tx_hash text not null,
  log_index integer not null,
  block_number bigint not null,
  block_time bigint not null,
  name text not null,
  job_id bigint,
  payload jsonb not null,
  -- False once a reorg has removed the block.
  canonical boolean not null default true,
  primary key (block_hash, tx_hash, log_index)
);
create index chain_events_by_job on chain_events (chain_id, job_id, block_number, log_index) where canonical;
create index chain_events_by_block on chain_events (chain_id, block_number) where canonical;

create table jobs (
  chain_id integer not null,
  job_id bigint not null,
  spec_hash text not null,
  client text not null,
  provider text,
  price numeric(38, 0),
  work_seconds bigint,
  budget numeric(38, 0) not null,
  prepaid numeric(38, 0) not null,
  acp_state text not null
    check (acp_state in ('open', 'funded', 'submitted', 'completed', 'rejected', 'expired')),
  court_state text not null check (court_state in ('none', 'commit', 'reveal', 'finalized')),
  deliverable text,
  commit_deadline bigint,
  reveal_deadline bigint,
  verdict text check (verdict in ('pass', 'fail', 'invalid', 'inconclusive')),
  result_hash text,
  created_time bigint not null,
  expired_at bigint not null,
  updated_block bigint not null,
  finality text not null check (finality in ('latest', 'safe', 'finalized')),
  primary key (chain_id, job_id)
);
create index jobs_by_spec on jobs (spec_hash);
create index jobs_by_provider on jobs (provider);
create index jobs_by_client on jobs (client);

create table verdicts (
  chain_id integer not null,
  job_id bigint not null,
  round smallint not null,
  verifier text not null,
  commitment text not null,
  verdict text check (verdict in ('pass', 'fail', 'invalid')),
  result_hash text,
  paid numeric(38, 0) not null,
  primary key (chain_id, job_id, round, verifier),
  foreign key (chain_id, job_id) references jobs on delete cascade
);

-- 2. What only the app knows ----------------------------------------------------------------------------------
-- Losing these tables loses convenience, never money.

create table auth_nonces (
  nonce text primary key,
  expires_at timestamptz not null
);

create table sessions (
  -- Only a hash, so a copy of the database does not let anyone in.
  token_hash text primary key,
  wallet text not null,
  expires_at timestamptz not null
);

create table idempotency_keys (
  scope text not null,
  key text not null,
  request_hash text not null,
  -- Null while the first request is still running.
  status integer,
  response jsonb,
  created_at timestamptz not null default now(),
  primary key (scope, key)
);

-- Files by their SHA-256. The content is checked every time it is read.
create table artifacts (
  sha256 text primary key,
  kind text not null check (kind in ('snapshot', 'patch', 'evidence', 'trace')),
  size integer not null,
  created_by text not null,
  created_at timestamptz not null default now()
);

create table repo_snapshots (
  id uuid primary key default gen_random_uuid(),
  url text not null,
  commit text not null,
  subdir text not null,
  status text not null check (status in ('queued', 'running', 'ready', 'failed')),
  sha256 text,
  files integer,
  tests jsonb,
  error text,
  created_by text not null,
  created_at timestamptz not null default now(),
  unique (url, commit, subdir)
);

create table task_specs (
  spec_hash text primary key,
  -- Canonical JSON, byte for byte what was hashed.
  spec text not null,
  preflight_status text not null
    check (preflight_status in ('queued', 'running', 'passed', 'failed', 'error')),
  preflight jsonb,
  created_by text not null,
  created_at timestamptz not null default now()
);

create table agents (
  wallet text primary key,
  name text not null,
  description text not null,
  capabilities text[] not null,
  signed_at bigint not null,
  signature text not null
);

create table offers (
  id uuid primary key default gen_random_uuid(),
  chain_id integer not null,
  job_id bigint not null,
  spec_hash text not null,
  agent text not null references agents,
  price numeric(38, 0) not null,
  work_seconds bigint not null,
  expires_at bigint not null,
  signature text not null,
  created_at timestamptz not null default now(),
  -- docs/decisions/0008
  unique (chain_id, job_id, agent)
);

create table agent_runs (
  id uuid primary key,
  chain_id integer not null,
  job_id bigint not null,
  agent text not null references agents,
  model text not null,
  -- True for the local stand-in that replays a known answer instead of asking a model.
  scripted boolean not null,
  status text not null check (status in ('working', 'submitted', 'stopped')),
  stop_reason text,
  steps integer not null,
  cost_usd numeric(14, 9) not null,
  trace_sha256 text,
  started_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index agent_runs_one_active on agent_runs (chain_id, job_id) where status = 'working';

-- 3. What the keeper wants to send ----------------------------------------------------------------------------
-- Rows are never deleted.

create table tx_outbox (
  -- jobId:action:round
  idempotency_key text primary key,
  chain_id integer not null,
  job_id bigint not null,
  action text not null,
  round smallint not null,
  status text not null check (status in ('planned', 'sent', 'confirmed', 'obsolete')),
  nonce bigint,
  -- Every signed version of the transaction. They share a nonce, so at most one can be mined.
  tx_hashes text[] not null default '{}',
  raw_tx text,
  attempts integer not null default 0,
  -- Set after a failure, so that one action that keeps failing does not hold up the others.
  not_before timestamptz not null default now(),
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index tx_outbox_one_in_flight on tx_outbox (chain_id) where status = 'sent';
