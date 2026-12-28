import type { Address } from "@payonpass/shared";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { createSiweMessage } from "viem/siwe";
import { getConnection, signMessage } from "wagmi/actions";

import { api } from "./api";
import { marketQuery } from "./queries";
import { wagmiConfig } from "./wagmi";

/**
 * Signs in with the connected wallet, unless it is signed in already (TGS-1, EIP-4361). Only needed to read a
 * repository and to check a task, because both start containers on our side.
 */
export function useSignIn(): () => Promise<void> {
  const queries = useQueryClient();
  return useCallback(async () => {
    const { address } = getConnection(wagmiConfig);
    if (!address) throw new Error("Connect a wallet first");
    const { wallet } = await api<{ wallet: Address | null }>("/v1/auth/session");
    if (wallet === address.toLowerCase()) return;

    const { chainId } = await queries.ensureQueryData(marketQuery);
    const { nonce } = await api<{ nonce: string }>("/v1/auth/nonce", { method: "POST" });
    const message = createSiweMessage({
      address,
      chainId,
      domain: window.location.host,
      uri: window.location.origin,
      version: "1",
      nonce,
      statement: "Sign in to PayOnPass. This does not cost anything.",
    });
    const signature = await signMessage(wagmiConfig, { message });
    await api("/v1/auth/verify", { method: "POST", body: { message, signature } });
  }, [queries]);
}
