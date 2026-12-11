import type { BuiltTx } from "@meshsdk/core";
import { Address as CstAddress } from "@meshsdk/core-cst";
import {
  formatPoolId,
  type KinPoolContract,
  type LiveParams,
  paymentKeyHash,
  type PoolState,
  type SeedUtxo,
} from "kin-pool-off-chain";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import {
  type AppProvider,
  type Cip30Api,
  createContract,
  createProvider,
  discoverPools,
  enableWallet,
  installedWallets,
  isProviderReady,
  loadProviderSettings,
  type ProviderSettings,
  saveProviderSettings,
  SETTINGS_DEPLOYMENT,
  waitForTx,
} from "./chain";
import { message } from "./lib/format";
import { fetchPoolHistory, type PoolHistory } from "./lib/history";

export type Wallet = { id: string; api: Cip30Api; key: string; address: string; name: string; icon: string };
export type ListedPool = { name: string; pool: PoolState };

export type TxStep = "preparing" | "wallet" | "submitted" | "confirmed" | "failed";
export type TxState = {
  id: number;
  label: string;
  step: TxStep;
  txHash?: string;
  error?: string;
  /** "Someone acted on the pool first": offer a retry. */
  stale?: boolean;
  done?: string;
  retry?: () => void;
};

type Ctx = {
  providerSettings: ProviderSettings;
  setProviderSettings: (s: ProviderSettings) => void;
  provider: AppProvider | null;
  reader: KinPoolContract | null;
  deployed: boolean;
  wallet: Wallet | null;
  connect: (id: string) => Promise<void>;
  disconnect: () => void;
  params: LiveParams | null;
  pools: ListedPool[];
  loading: boolean;
  loadError: string | null;
  refresh: () => Promise<void>;
  /** A pool by seed: from the list, or fetched (and listed) if opened by link. */
  getPool: (seed: SeedUtxo) => Promise<ListedPool | null>;
  history: (pool: PoolState) => PoolHistory | undefined;
  loadHistory: (pool: PoolState, force?: boolean) => Promise<void>;
  now: number;
  tx: TxState | null;
  dismissTx: () => void;
  run: (
    label: string,
    build: (c: KinPoolContract) => Promise<BuiltTx>,
    opts?: { done?: string; after?: (txHash: string) => void },
  ) => Promise<boolean>;
  showProvider: boolean;
  setShowProvider: (v: boolean) => void;
  showWallets: boolean;
  setShowWallets: (v: boolean) => void;
};

const AppContext = createContext<Ctx | null>(null);

export function useApp(): Ctx {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error("useApp outside AppProvider");
  return ctx;
}

const LAST_WALLET = "kinpool.wallet";

/** Turn the errors people actually hit into plain words. */
export function friendlyError(err: unknown): { text: string; stale: boolean } {
  const raw = message(err);
  const t = raw.toLowerCase();
  if (/user (declined|rejected|canceled|cancelled)|declined|refused to sign|user abort/.test(t))
    return { text: "You cancelled in your wallet. Nothing was sent.", stale: false };
  if (/badinputsutxo|bad ?inputs|valuenotconserved|already been spent|unknown.*input|inputs? .*spent/.test(t))
    return { text: "Someone acted on this pool first. Refresh and try again.", stale: true };
  if (/insufficient|not enough|utxo balance|balance insufficient|no utxos/.test(t))
    return { text: "Not enough ADA in your wallet for this transaction and its fees.", stale: false };
  if (/switch your wallet/.test(t)) return { text: raw, stale: false };
  if (/outsidevalidity|validity interval|pasthorizon/.test(t))
    return { text: "The transaction's time window closed before it reached the chain. Try again.", stale: true };
  return { text: raw.length > 300 ? `${raw.slice(0, 300)}…` : raw, stale: false };
}

export function AppStateProvider({ children }: { children: ReactNode }) {
  const [providerSettings, setSettings] = useState<ProviderSettings>(loadProviderSettings);
  const [showProvider, setShowProvider] = useState(false);
  const [showWallets, setShowWallets] = useState(false);
  const [wallet, setWallet] = useState<Wallet | null>(null);
  const [params, setParams] = useState<LiveParams | null>(null);
  const [pools, setPools] = useState<ListedPool[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [histories, setHistories] = useState<Map<string, PoolHistory>>(new Map());
  const [now, setNow] = useState(Date.now());
  const [tx, setTx] = useState<TxState | null>(null);
  const txId = useRef(0);
  const historyLoads = useRef(new Map<string, Promise<void>>());

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  const deployed = SETTINGS_DEPLOYMENT !== null;
  const provider = useMemo(
    () => (isProviderReady(providerSettings) ? createProvider(providerSettings) : null),
    [providerSettings],
  );
  const reader = useMemo<KinPoolContract | null>(
    () => (provider && deployed ? createContract(provider, null) : null),
    [provider, deployed],
  );

  const setProviderSettings = useCallback((s: ProviderSettings) => {
    saveProviderSettings(s);
    setSettings(s);
    setHistories(new Map());
  }, []);

  const refresh = useCallback(async () => {
    if (!reader || !provider) return;
    setLoading(true);
    try {
      const [settings, found] = await Promise.all([
        reader.fetchSettings(),
        discoverPools(reader, provider, providerSettings.kind),
      ]);
      setParams(settings.params);
      setPools((old) => {
        // Keep pools opened by link that discovery doesn't know about.
        const ids = new Set(found.map((p) => formatPoolId(p.pool.seed)));
        const extra = old.filter((p) => !ids.has(formatPoolId(p.pool.seed)));
        return [...found, ...extra];
      });
      setLoadError(null);
    } catch (err) {
      setLoadError(message(err));
    } finally {
      setLoading(false);
    }
  }, [reader, provider, providerSettings.kind]);

  useEffect(() => {
    void refresh();
    const t = setInterval(() => void refresh(), 60_000);
    return () => clearInterval(t);
  }, [refresh]);

  const getPool = useCallback(
    async (seed: SeedUtxo): Promise<ListedPool | null> => {
      const id = formatPoolId(seed);
      const listed = pools.find((p) => formatPoolId(p.pool.seed) === id);
      if (listed) return listed;
      if (!reader) return null;
      const pool = await reader.fetchPool(seed);
      if (!pool) return null;
      const entry = { name: "Shared pool", pool };
      setPools((old) => (old.some((p) => formatPoolId(p.pool.seed) === id) ? old : [...old, entry]));
      return entry;
    },
    [pools, reader],
  );

  const loadHistory = useCallback(
    async (pool: PoolState, force = false) => {
      if (!provider) return;
      const key = `${pool.policyId}:${pool.utxo.input.txHash}`;
      if (!force && historyLoads.current.has(key)) return historyLoads.current.get(key);
      const p = (async () => {
        try {
          const h = await fetchPoolHistory(provider, providerSettings.kind, pool);
          setHistories((old) => new Map(old).set(pool.policyId, h));
        } catch {
          historyLoads.current.delete(key);
        }
      })();
      historyLoads.current.set(key, p);
      return p;
    },
    [provider, providerSettings.kind],
  );

  const history = useCallback((pool: PoolState) => histories.get(pool.policyId), [histories]);

  const connect = useCallback(async (id: string) => {
    const api = await enableWallet(id);
    const raw = await api.getChangeAddress();
    // CIP-30 wallets return the address as hex bytes.
    const address = raw.startsWith("addr") ? raw : CstAddress.fromBytes(raw as never).toBech32();
    const info = installedWallets().find((w) => w.id === id);
    setWallet({ id, api, address, key: paymentKeyHash(address), name: info?.name ?? id, icon: info?.icon ?? "" });
    localStorage.setItem(LAST_WALLET, id);
  }, []);

  const disconnect = useCallback(() => {
    setWallet(null);
    localStorage.removeItem(LAST_WALLET);
  }, []);

  // Reconnect the last wallet if it still allows this site.
  useEffect(() => {
    const id = localStorage.getItem(LAST_WALLET);
    if (!id) return;
    const t = setTimeout(async () => {
      const entry = (window as unknown as { cardano?: Record<string, { isEnabled?: () => Promise<boolean> }> })
        .cardano?.[id];
      try {
        if (entry?.isEnabled && (await entry.isEnabled())) await connect(id);
      } catch {
        /* stay disconnected */
      }
    }, 300);
    return () => clearTimeout(t);
  }, [connect]);

  const run = useCallback<Ctx["run"]>(
    async (label, build, opts) => {
      if (!provider) {
        setShowProvider(true);
        return false;
      }
      if (!wallet) {
        setShowWallets(true);
        return false;
      }
      const id = ++txId.current;
      const retry = () => void run(label, build, opts);
      const update = (patch: Partial<TxState>) =>
        setTx((old) => (old && old.id === id ? { ...old, ...patch } : old));
      setTx({ id, label, step: "preparing", retry });
      try {
        const built = await build(createContract(provider, wallet.api));
        update({ step: "wallet" });
        await built.sign();
        await built.submit();
        update({ step: "submitted", txHash: built.txHash });
        await waitForTx(provider, built.txHash);
        update({ step: "confirmed", done: opts?.done });
        opts?.after?.(built.txHash);
        await refresh();
        return true;
      } catch (err) {
        const { text, stale } = friendlyError(err);
        update({ step: "failed", error: text, stale });
        if (stale) void refresh();
        return false;
      }
    },
    [provider, wallet, refresh],
  );

  const value: Ctx = {
    providerSettings,
    setProviderSettings,
    provider,
    reader,
    deployed,
    wallet,
    connect,
    disconnect,
    params,
    pools,
    loading,
    loadError,
    refresh,
    getPool,
    history,
    loadHistory,
    now,
    tx,
    dismissTx: () => setTx(null),
    run,
    showProvider,
    setShowProvider,
    showWallets,
    setShowWallets,
  };
  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}
