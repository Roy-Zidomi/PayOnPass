"use client";

import { QueryClientProvider } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { WagmiProvider } from "wagmi";

import { createQueryClient, useChainClock } from "@/lib/queries";
import { wagmiConfig } from "@/lib/wagmi";

export function Providers({ children }: { children: ReactNode }) {
  const [queryClient] = useState(createQueryClient);
  return (
    <WagmiProvider config={wagmiConfig}>
      <QueryClientProvider client={queryClient}>
        <ChainClock />
        {children}
      </QueryClientProvider>
    </WagmiProvider>
  );
}

function ChainClock() {
  useChainClock();
  return null;
}
