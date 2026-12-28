import { LOCAL_CHAIN_ID } from "@payonpass/shared";
import { type Address, getAddress, http, numberToHex, SwitchChainError } from "viem";
import { ChainNotConfiguredError, createConnector } from "wagmi";

/**
 * Accounts of the local chain. Its node holds their keys and signs for whoever asks, so there is nothing to
 * install. They are worth nothing anywhere else, and this file is only used when the app is built for it.
 */
export const LOCAL_WALLETS = [
  {
    id: "local-client",
    name: "Client",
    note: "Posts tasks and pays for them",
    address: "0x70997970c51812dc3a010c7d01b50e0d17dc79c8",
  },
  {
    id: "local-stranger",
    name: "Somebody else",
    note: "Has nothing to do with your jobs",
    address: "0x976ea74026e726554db657fa54763abd0c3a0aa9",
  },
] as const satisfies readonly { id: string; name: string; note: string; address: Address }[];

type Item = { "localWallet.current": string };

export function localWallet(wallet: (typeof LOCAL_WALLETS)[number], rpcUrl: string) {
  const accounts = [getAddress(wallet.address)] as const;

  return createConnector<unknown, Record<string, unknown>, Item>((config) => {
    const { request } = http(rpcUrl)({ retryCount: 0 });
    const provider = {
      async request(call: { method: string; params?: unknown }): Promise<unknown> {
        if (call.method === "eth_accounts" || call.method === "eth_requestAccounts")
          return accounts;
        if (call.method === "eth_chainId") return numberToHex(LOCAL_CHAIN_ID);
        return request(call);
      },
    };
    return {
      id: wallet.id,
      name: wallet.name,
      type: "local",
      async connect() {
        await config.storage?.setItem("localWallet.current", wallet.id);
        return { accounts: accounts as never, chainId: LOCAL_CHAIN_ID };
      },
      async disconnect() {
        await config.storage?.removeItem("localWallet.current");
      },
      getAccounts: () => Promise.resolve(accounts),
      getChainId: () => Promise.resolve(LOCAL_CHAIN_ID),
      getProvider: () => Promise.resolve(provider),
      isAuthorized: async () =>
        (await config.storage?.getItem("localWallet.current")) === wallet.id,
      switchChain({ chainId }) {
        const chain = config.chains.find(({ id }) => id === chainId && id === LOCAL_CHAIN_ID);
        return chain
          ? Promise.resolve(chain)
          : Promise.reject(new SwitchChainError(new ChainNotConfiguredError()));
      },
      onAccountsChanged() {},
      onChainChanged() {},
      onDisconnect() {},
    };
  });
}
