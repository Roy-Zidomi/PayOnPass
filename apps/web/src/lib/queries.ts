import {
  type AgentView,
  artifactHashOf,
  type EvidenceView,
  type Hex32,
  isTerminal,
  type JobDetail,
  type JobStatus,
  type JobSummary,
  type MarketConfig,
  Trace,
} from "@payonpass/shared";
import {
  keepPreviousData,
  QueryClient,
  queryOptions,
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useConnection } from "wagmi";

import { api, API_URL, ApiProblem, ApiUnreachable, artifactUrl } from "./api";
import { readBalance, readChainJob, readChainTime, readPayment } from "./chain";

const SECOND = 1000;

export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 2 * SECOND,
        // Asking again does not change a refusal.
        retry: (failures, error) => !(error instanceof ApiProblem) && failures < 2,
      },
    },
  });
}

/**
 * A query without data forgets its error whenever it tries again. While a server is down, the page would jump
 * between the error and its skeleton every few seconds, and nothing on it could be used. So the last error counts
 * until there is an answer.
 */
function useLastError({ data, error }: { data: unknown; error: Error | null }): Error | null {
  const [last, setLast] = useState(error);
  const current = error ?? (data === undefined ? last : null);
  if (current !== last) setLast(current);
  return current;
}

// -------------------------------------------------------------------- Market

const SAVED_MARKET = "payonpass.market";

/** The rules and addresses are fixed on the chain, so the last known ones are still right without the API. */
async function readMarket(): Promise<MarketConfig> {
  try {
    const market = await api<MarketConfig>("/v1/config");
    localStorage.setItem(SAVED_MARKET, JSON.stringify(market));
    return market;
  } catch (error) {
    const saved = localStorage.getItem(SAVED_MARKET);
    if (error instanceof ApiUnreachable && saved) return JSON.parse(saved) as MarketConfig;
    throw error;
  }
}

export const marketQuery = queryOptions({
  queryKey: ["market"],
  queryFn: readMarket,
  staleTime: 30 * SECOND,
});

export function useMarket(): MarketConfig | undefined {
  return useQuery(marketQuery).data;
}

export function useChainClock(): void {
  const market = useMarket();
  useQuery({
    queryKey: ["chain-time", market?.chainId],
    queryFn: async () => String(await readChainTime(market!)),
    enabled: market !== undefined,
    refetchInterval: 20 * SECOND,
  });
}

/** Test USDC in the connected wallet. */
export function useBalance(): bigint | undefined {
  const market = useMarket();
  const { address } = useConnection();
  return useQuery({
    queryKey: ["balance", market?.chainId, address],
    queryFn: () => readBalance(market!, address!),
    enabled: market !== undefined && address !== undefined,
    refetchInterval: 10 * SECOND,
  }).data;
}

// ---------------------------------------------------------------------- Jobs

export interface JobFilter {
  status?: readonly JobStatus[];
  client?: string | undefined;
}

export function useJobs({ status = [], client }: JobFilter, limit = 20) {
  const query = useInfiniteQuery({
    queryKey: ["jobs", status, client, limit],
    queryFn: ({ pageParam }) => {
      const query = new URLSearchParams(status.map((value) => ["status", value]));
      query.set("limit", String(limit));
      if (client) query.set("client", client);
      if (pageParam) query.set("before", pageParam);
      return api<{ jobs: JobSummary[]; next: string | null }>(`/v1/jobs?${query}`);
    },
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.next,
    placeholderData: keepPreviousData,
    refetchInterval: 5 * SECOND,
  });
  const { refetch, hasNextPage, fetchNextPage, isFetchingNextPage } = query;
  const answer = query.isPlaceholderData ? undefined : query.data;
  const error = useLastError({ data: answer, error: query.error });
  // The jobs of the filter before are only shown while the answer for this one is on its way.
  const data = error ? answer : query.data;
  return { data, error, refetch, hasNextPage, fetchNextPage, isFetchingNextPage };
}

export function useJob(jobId: string) {
  const queries = useQueryClient();
  const query = useQuery({
    queryKey: ["job", jobId],
    queryFn: () => api<JobDetail>(`/v1/jobs/${jobId}`),
    // The feed below is faster. This covers a lost connection, and blocks that become final.
    refetchInterval: ({ state: { data } }) =>
      data && isTerminal(data.status) && data.finality === "finalized" ? false : 4 * SECOND,
  });
  const exists = query.data !== undefined;
  useEffect(() => {
    if (!exists) return;
    const feed = new EventSource(`${API_URL}/v1/jobs/${jobId}/events`);
    const refresh = () => void queries.invalidateQueries({ queryKey: ["job", jobId] });
    feed.addEventListener("open", refresh);
    feed.addEventListener("change", refresh);
    return () => feed.close();
  }, [exists, jobId, queries]);
  return { data: query.data, error: useLastError(query), refetch: query.refetch };
}

export function useEvidence(jobId: string, enabled: boolean) {
  return useQuery({
    queryKey: ["job", jobId, "evidence"],
    queryFn: () => api<{ evidence: EvidenceView[] }>(`/v1/jobs/${jobId}/evidence`),
    enabled,
    // A verifier publishes its evidence a moment after its vote.
    refetchInterval: ({ state: { data } }) =>
      data?.evidence.every((view) => view.evidence) ? false : 3 * SECOND,
  });
}

/** The job as the contracts see it. Works without our servers. */
export function useChainJob(jobId: string, enabled = true) {
  const market = useMarket();
  const query = useQuery({
    queryKey: ["job", jobId, "chain"],
    queryFn: () => readChainJob(market!, BigInt(jobId)),
    enabled: enabled && market !== undefined,
    refetchInterval: 10 * SECOND,
  });
  return { data: query.data, error: useLastError(query) };
}

export function usePayment(jobId: string, enabled: boolean) {
  const market = useMarket();
  return useQuery({
    queryKey: ["job", jobId, "payment"],
    queryFn: () => readPayment(market!, BigInt(jobId)),
    enabled: enabled && market !== undefined,
  });
}

// --------------------------------------------------------------------- Files

/** Files are named after their hash and never change. */
const FOREVER = { staleTime: Infinity, gcTime: Infinity } as const;

/** Reads a file and checks that it is the one its hash stands for. */
async function readFile(hash: Hex32): Promise<{ bytes: Uint8Array<ArrayBuffer>; text: string }> {
  const answer = await fetch(artifactUrl(hash)).catch((error: unknown) => {
    throw new ApiUnreachable(error);
  });
  if (!answer.ok) throw new Error("The file is not in the storage");
  const bytes = new Uint8Array(await answer.arrayBuffer());
  if (artifactHashOf(bytes) !== hash) {
    throw new Error("The file in the storage is not the one whose hash was handed in");
  }
  return { bytes, text: new TextDecoder().decode(bytes) };
}

export function usePatch(hash: Hex32 | null) {
  return useQuery({
    queryKey: ["patch", hash],
    queryFn: () => readFile(hash!),
    enabled: hash !== null,
    ...FOREVER,
  });
}

export function useTrace(hash: Hex32 | null) {
  return useQuery({
    queryKey: ["trace", hash],
    queryFn: async () => Trace.parse(JSON.parse((await readFile(hash!)).text)),
    enabled: hash !== null,
    ...FOREVER,
  });
}

// -------------------------------------------------------------------- Agents

export function useAgents() {
  const query = useQuery({
    queryKey: ["agents"],
    queryFn: () => api<{ agents: AgentView[] }>("/v1/agents"),
    refetchInterval: 15 * SECOND,
  });
  return { data: query.data, error: useLastError(query), refetch: query.refetch };
}

export function useAgent(wallet: string) {
  const query = useQuery({
    queryKey: ["agent", wallet],
    queryFn: () => api<{ agent: AgentView; jobs: JobSummary[] }>(`/v1/agents/${wallet}`),
    refetchInterval: 10 * SECOND,
  });
  return { data: query.data, error: useLastError(query), refetch: query.refetch };
}
