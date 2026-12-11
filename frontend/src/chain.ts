import { BlockfrostProvider, KoiosProvider } from "@meshsdk/core";
import {
  formatPoolId,
  KinPoolContract,
  type KinPoolProvider,
  POOL_METADATA_LABEL,
  type PoolState,
  type SeedUtxo,
  type SettingsDeployment,
  settingsRefFor,
} from "kin-pool-off-chain";

import deployment from "../../deployments/preprod.json";

// Chain access for the dApp: the provider (Blockfrost or Koios, with a key the
// user supplies), the CIP-30 wallet, and the KinPoolContract bound to the
// protocol's Settings instance deployed on preprod.

export type ProviderKind = "blockfrost" | "koios";

export type ProviderSettings = {
  kind: ProviderKind;
  blockfrostProjectId: string;
  koiosApiKey: string;
};

const STORAGE_KEY = "kinpool.provider";

/** Provider settings: what the user saved in the app, else the .env values. */
export function loadProviderSettings(): ProviderSettings {
  const fromEnv: ProviderSettings = {
    kind: (import.meta.env.VITE_PROVIDER as ProviderKind) === "koios" ? "koios" : "blockfrost",
    blockfrostProjectId: import.meta.env.VITE_BLOCKFROST_PROJECT_ID ?? "",
    koiosApiKey: import.meta.env.VITE_KOIOS_API_KEY ?? "",
  };
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null") as Partial<ProviderSettings> | null;
    return saved ? { ...fromEnv, ...saved } : fromEnv;
  } catch {
    return fromEnv;
  }
}

export function saveProviderSettings(settings: ProviderSettings): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
}

export const NETWORK = (import.meta.env.VITE_NETWORK ?? deployment.network ?? "preprod") as
  | "preprod"
  | "preview"
  | "mainnet";

/**
 * Use the Vite server's Koios relay (on by default; set VITE_KOIOS_RELAY=0
 * when the app is hosted somewhere that can reach Koios without it).
 */
const KOIOS_RELAY = import.meta.env.VITE_KOIOS_RELAY !== "0";

export function isProviderReady(s: ProviderSettings): boolean {
  return s.kind === "koios" || s.blockfrostProjectId.trim() !== "";
}

/** The chain provider the app uses, with the raw HTTP helpers both offer. */
export type AppProvider = KinPoolProvider & {
  get: (path: string) => Promise<any>;
  post: (path: string, body: unknown) => Promise<any>;
};

export function createProvider(s: ProviderSettings): AppProvider {
  if (s.kind === "koios") {
    const net = NETWORK === "mainnet" ? "api" : NETWORK;
    // Construct by network name, passing no token when there is no key so
    // Mesh sends no Authorization header (its base-URL form would send
    // "Bearer undefined", which Koios refuses). Then point it at the relay the
    // Vite server provides (see vite.config.ts): Koios's responses carry no
    // CORS header, so the browser can't call it directly.
    const koios = new KoiosProvider(net, (s.koiosApiKey.trim() || undefined) as string);
    if (KOIOS_RELAY) {
      (koios as unknown as { _axiosInstance: { defaults: { baseURL: string } } })._axiosInstance.defaults.baseURL =
        `${window.location.origin}/koios/${net}/api/v1`;
    }
    return koios;
  }
  return new BlockfrostProvider(s.blockfrostProjectId.trim());
}

/** The protocol's Settings deployment on this network, if it has one. */
export const SETTINGS_DEPLOYMENT = deployment.settings as SettingsDeployment | null;
/** Policy id of the deployed Settings token (for "verify on chain" links). */
export const SETTINGS_POLICY =
  (deployment as { settingsInstance?: { policyId?: string } }).settingsInstance?.policyId ?? null;

/** The deployed (unparameterised) kin_pool validator, if recorded. */
const DEPLOYED_VALIDATOR = (deployment as { validator?: { compiledCode: string } | null }).validator?.compiledCode;

/** Pools listed in deployments/preprod.json (the demo pools). */
export const FEATURED_POOLS = (deployment.pools as { name: string; id: string }[]) ?? [];

// --------------------------------------------------------------------------
// CIP-30 wallets
// --------------------------------------------------------------------------

export type Cip30Api = {
  getNetworkId(): Promise<number>;
  getChangeAddress(): Promise<string>;
  getUtxos(): Promise<string[] | undefined>;
  signTx(tx: string, partial?: boolean): Promise<string>;
  submitTx(tx: string): Promise<string>;
};

export type InstalledWallet = { id: string; name: string; icon: string };

type Cip30Entry = { name: string; icon: string; apiVersion: string; enable(): Promise<Cip30Api> };

function cardano(): Record<string, Cip30Entry> {
  return ((window as unknown as { cardano?: Record<string, Cip30Entry> }).cardano ?? {});
}

export function installedWallets(): InstalledWallet[] {
  return Object.entries(cardano())
    .filter(([, w]) => typeof w?.enable === "function" && typeof w?.name === "string")
    .map(([id, w]) => ({ id, name: w.name, icon: w.icon }));
}

export async function enableWallet(id: string): Promise<Cip30Api> {
  const entry = cardano()[id];
  if (!entry) throw new Error(`Wallet "${id}" is not installed`);
  const api = await entry.enable();
  const networkId = await api.getNetworkId();
  if (NETWORK !== "mainnet" && networkId !== 0) {
    throw new Error(`Switch your wallet to the ${NETWORK} test network`);
  }
  return api;
}

// --------------------------------------------------------------------------
// The contract
// --------------------------------------------------------------------------

export function settingsRef() {
  if (SETTINGS_DEPLOYMENT === null) return null;
  return settingsRefFor(SETTINGS_DEPLOYMENT, NETWORK === "mainnet" ? 1 : 0);
}

/**
 * A KinPoolContract. Without a wallet it can only read (fetchPool,
 * fetchSettings, scriptsFor); building a transaction needs the wallet.
 */
export function createContract(provider: KinPoolProvider, wallet: Cip30Api | null): KinPoolContract {
  const settings = settingsRef();
  if (settings === null) throw new Error("Kin Pool is not deployed on this network yet");
  return new KinPoolContract({
    provider,
    network: NETWORK,
    wallet: (wallet ?? undefined) as never,
    settings,
    compiledCode: DEPLOYED_VALIDATOR,
  });
}

/**
 * Pools to show: the featured ones, the ones this browser opened or created,
 * and, with Blockfrost, every pool announced on chain under the Kin Pool
 * metadata label for this Settings instance. Every candidate is verified by
 * re-deriving its script and finding the state token at its address, so a
 * forged metadata entry cannot list a fake pool.
 */
export async function discoverPools(
  contract: KinPoolContract,
  provider: AppProvider,
  kind: ProviderKind,
): Promise<{ name: string; pool: PoolState }[]> {
  const candidates = new Map<string, string>();
  for (const p of FEATURED_POOLS) candidates.set(p.id, p.name);
  for (const p of localPools()) if (!candidates.has(p.id)) candidates.set(p.id, p.name);

  if (kind === "blockfrost") {
    try {
      const entries = (await provider.get(
        `metadata/txs/labels/${POOL_METADATA_LABEL}?order=desc&count=50`,
      )) as { tx_hash: string; json_metadata: unknown }[];
      for (const e of entries ?? []) {
        const m = e.json_metadata as { name?: string; pool?: [string, string, number]; settings?: string };
        if (!m?.pool || m.settings !== contract.settings.policyId) continue;
        const id = formatPoolId({ txHash: `${m.pool[0]}${m.pool[1]}`, outputIndex: Number(m.pool[2]) });
        if (!candidates.has(id)) candidates.set(id, String(m.name ?? "Kin Pool").slice(0, 64));
      }
    } catch {
      // No metadata yet, or the endpoint is unavailable: list the known pools.
    }
  }

  const found = await Promise.all(
    [...candidates].map(async ([id, name]) => {
      try {
        const [txHash, index] = id.split("#");
        const pool = await contract.fetchPool({ txHash: txHash!, outputIndex: Number(index) });
        return pool ? { name, pool } : null;
      } catch {
        return null;
      }
    }),
  );
  return found.filter((p): p is { name: string; pool: PoolState } => p !== null);
}

const LOCAL_POOLS = "kinpool.pools";

export function localPools(): { name: string; id: string }[] {
  try {
    return JSON.parse(localStorage.getItem(LOCAL_POOLS) ?? "[]");
  } catch {
    return [];
  }
}

export function rememberPool(name: string, seed: SeedUtxo): void {
  const id = formatPoolId(seed);
  const pools = localPools().filter((p) => p.id !== id);
  localStorage.setItem(LOCAL_POOLS, JSON.stringify([{ name, id }, ...pools]));
}

/** Wait until the provider sees a submitted transaction. */
export async function waitForTx(provider: KinPoolProvider, txHash: string, timeoutMs = 300_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if ((await provider.fetchUTxOs(txHash)).length > 0) return;
    } catch {
      // not indexed yet
    }
    await new Promise((r) => setTimeout(r, 3000));
  }
  throw new Error(`Transaction ${txHash} was not confirmed in time`);
}
