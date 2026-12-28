import { CHAINS } from "@payonpass/shared";
import { createConfig, createStorage, http, injected } from "wagmi";
import { baseSepolia, foundry } from "wagmi/chains";

import { LOCAL_WALLETS, localWallet } from "./local-wallet";

/** Set by `make dev` and by the end-to-end tests. A public build does not have it. */
const localRpc = process.env.NEXT_PUBLIC_LOCAL_RPC_URL;

const localChain = {
  ...foundry,
  name: CHAINS[31337].name,
  rpcUrls: { default: { http: [localRpc ?? foundry.rpcUrls.default.http[0]] } },
} as const;

/** Test networks only. Which of the two is used is decided by the contracts the API reports. */
export const wagmiConfig = createConfig({
  chains: [baseSepolia, localChain],
  connectors: [
    ...(localRpc ? LOCAL_WALLETS.map((wallet) => localWallet(wallet, localRpc)) : []),
    injected(),
  ],
  transports: {
    [baseSepolia.id]: http(undefined, { batch: true }),
    [localChain.id]: http(undefined, { batch: true }),
  },
  pollingInterval: localRpc ? 500 : 2000,
  storage: createStorage({
    key: "payonpass",
    storage: typeof window === "undefined" ? undefined : window.localStorage,
  }),
  ssr: true,
});

export type ChainId = (typeof wagmiConfig)["chains"][number]["id"];

declare module "wagmi" {
  interface Register {
    config: typeof wagmiConfig;
  }
}
