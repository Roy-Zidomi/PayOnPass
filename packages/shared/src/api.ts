import type { Evidence, TestResult, VoteVerdict } from "./evidence.ts";
import type { Address, Hex32 } from "./hex.ts";
import type { CourtVerdict, Finality, JobStatus } from "./status.ts";
import type { TaskSpec } from "./task-spec.ts";

/**
 * Answers of the HTTP API. Amounts are decimal strings in base units, times are Unix seconds, and addresses
 * are lowercase.
 */

export interface ApiError {
  error: { code: string; message: string; issues?: { path: string; message: string }[] };
}

export interface MarketConfig {
  chainId: number;
  contracts: { usdc: Address; commerce: Address; court: Address; marketHook: Address };
  panel: Address[];
  quorum: number;
  feePerVote: string;
  verificationFee: string;
  platformFeeBps: number;
  maxBudget: string;
  commitSeconds: number;
  revealSeconds: number;
  /** T_settle in the PRD. */
  settlementSeconds: number;
  paused: boolean;
}

export type CourtState = "none" | "commit" | "reveal" | "finalized";

export interface JobSummary {
  jobId: string;
  specHash: Hex32;
  /** `null` when the specification was never given to this app. */
  title: string | null;
  client: Address;
  provider: Address | null;
  price: string | null;
  budget: string;
  prepaid: string;
  workSeconds: number | null;
  status: JobStatus;
  /** Money was locked at some point. Tells a cancelled job from one without a patch. */
  funded: boolean;
  court: CourtState;
  deliverable: Hex32 | null;
  commitDeadline: number | null;
  revealDeadline: number | null;
  verdict: CourtVerdict | null;
  resultHash: Hex32 | null;
  createdAt: number;
  submitDeadline: number;
  expiredAt: number;
  finality: Finality;
}

export interface OfferView {
  id: string;
  agent: Address;
  agentName: string;
  price: string;
  workSeconds: number;
  expiresAt: number;
  signature: `0x${string}`;
  record: AgentRecord;
}

export interface VoteView {
  verifier: Address;
  commitment: Hex32;
  verdict: VoteVerdict | null;
  resultHash: Hex32 | null;
  paid: string;
}

export const RUN_STATUSES = ["working", "submitted", "stopped"] as const;
export const STOP_REASONS = [
  "solved",
  "gave_up",
  "budget_reached",
  "time_reached",
  "steps_reached",
  "provider_error",
  "internal_error",
] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];
export type StopReason = (typeof STOP_REASONS)[number];

export interface RunView {
  id: string;
  agent: Address;
  model: string;
  scripted: boolean;
  status: RunStatus;
  stopReason: StopReason | null;
  steps: number;
  /** US dollars as a decimal string. */
  costUsd: string;
  trace: Hex32 | null;
  updatedAt: number;
}

export interface HistoryEntry {
  name: string;
  payload: Record<string, string | number>;
  txHash: Hex32;
  time: number;
  finality: Finality;
}

export interface JobDetail extends JobSummary {
  spec: TaskSpec | null;
  preflight: PreflightStatus | null;
  offers: OfferView[];
  votes: VoteView[];
  run: RunView | null;
  history: HistoryEntry[];
}

export interface EvidenceView {
  verifier: Address;
  verdict: VoteVerdict;
  resultHash: Hex32;
  /** `null` while the verifier has not published the file. */
  evidence: Evidence | null;
}

export interface AgentRecord {
  paid: number;
  failed: number;
  /** Funded jobs for which no patch arrived in time. */
  missed: number;
  active: number;
  earned: string;
}

export interface AgentView {
  wallet: Address;
  name: string;
  description: string;
  capabilities: string[];
  record: AgentRecord;
}

export type PreflightStatus = "queued" | "running" | "passed" | "failed" | "error";

export const PREFLIGHT_PROBLEMS = [
  "not_found",
  "unstable",
  "already_passes",
  "skipped",
  "fails_before_the_change",
  "timed_out",
  "test_file_not_loaded",
] as const;

export interface PreflightResult {
  ok: boolean;
  runs: number;
  tests: { name: string; role: "mustPass" | "mustNotBreak"; results: TestResult[] }[];
  problems: { code: (typeof PREFLIGHT_PROBLEMS)[number]; test: string | null }[];
}

export interface TaskSpecView {
  specHash: Hex32;
  spec: TaskSpec;
  preflight: { status: PreflightStatus; result: PreflightResult | null; error: string | null };
}

export interface SnapshotView {
  id: string;
  status: "queued" | "running" | "ready" | "failed";
  sha256: string | null;
  files: number | null;
  tests: { name: string; status: "passed" | "failed" | "skipped" }[] | null;
  /** A test file could not be loaded, so the list may be incomplete. */
  incomplete: boolean;
  error: string | null;
}

export interface UploadTicket {
  /** `false` when the file is there already and nothing needs to be sent. */
  needed: boolean;
  url: string;
  headers: Record<string, string>;
}

export interface Health {
  ok: boolean;
  chain: { latest: string; safe: string; finalized: string; secondsBehind: number } | null;
}
