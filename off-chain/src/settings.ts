import {
  type BuiltTx,
  type Data,
  deserializeAddress,
  deserializeDatum,
  type IFetcher,
  mConStr0,
  mConStr1,
  networkConfig,
  type NetworkInput,
  resolveScriptHash,
  toMeshUtxo,
  TxBuilder,
  type TxWallet,
  type UTxO,
} from "@meshsdk/core";
import {
  applyParts,
  launchParts,
  proposalTiming,
  proposeParts,
  SETTINGS_TOKEN_NAME,
  type SettingsDatum,
  type SettingsParams,
  settingsScriptAddress,
  settingsTypedScript,
} from "@contracts-library/meshjs";

import { chainTime, type KinPoolProvider, type SettingsRef } from "./contract.js";



// Version note: @contracts-library/meshjs (package.json) ships the Settings
// validator that the on-chain code reads through contracts-library-aiken
// (../on-chain/aiken.toml). Bump the two together.
//
// The protocol's Settings instance, driven through @contracts-library/meshjs
// (beta). It holds Kin Pool's protocol parameters (pause flag and protocol fee),
// which every pool's `kin_pool` validator reads. Changing them takes two
// transactions: `propose` writes
// the new value as pending, and `apply` makes it current once `applyDelay` ms
// have passed since the proposal's validity window closed. The library gives
// each transaction as Mesh `TxBuilder` parts; this module builds them, the same
// way ./contract.ts builds the pool transactions.
//
// Like ./contract.ts, this module has no Node-only dependencies.

/**
 * How long a propose transaction stays valid. It must outlast block production
 * (about 20 s on public networks) plus submission; apply waits for it to end.
 */
export const PROPOSE_TTL_MS = 180_000;

/** Lovelace locked with the settings NFT (enough for current + pending values). */
export const SETTINGS_UTXO_LOVELACE = 3_000_000n;

/** The protocol fee a new Settings instance starts with: 1% of each premium. */
export const DEFAULT_FEE_BPS = 100;


/**
 * Everything needed to re-derive a Settings instance: its one-shot seed UTxO,
 * the key that may propose and apply changes, and the apply delay. Persist it
 * (see `saveDeployment` in ./node.ts); pools are bound to it.
 */
export type SettingsDeployment = {
  seedUtxo: { txHash: string; outputIndex: number };
  /** Payment key hash allowed to propose and apply changes. */
  authKeyHash: string;
  /** Minimum ms between a proposal's validity window and its apply. */
  applyDelay: number;
};

/**
 * Kin Pool's protocol-wide parameters, held in the Settings datum's `current`
 * field (see on-chain/lib/protocol_settings.ak).
 */
export type KinParams = {
  /** Emergency stop: no joins, claims or payouts while true. */
  paused: boolean;
  /** Protocol fee on each join, in basis points of the premium (0..10000). */
  feeBps: number;
  /** Payment key hash (hex) that receives the protocol fee. */
  feeKeyHash: string;
};

/** The current value and any pending proposal. */
export type SettingsState = {
  params: KinParams;
  pending: { params: KinParams; applyAfter: number } | null;
};

/** The contracts-library parameters of a deployment. */
export function settingsParams(deployment: SettingsDeployment): SettingsParams {
  const auth = { kind: "key", hash: deployment.authKeyHash } as const;
  return {
    seedUtxo: deployment.seedUtxo,
    proposeAuth: auth,
    applyAuth: auth,
    applyDelay: deployment.applyDelay,
    settingsTokenName: SETTINGS_TOKEN_NAME,
  };
}

/**
 * The parameterised settings script. The typed variant only accepts values
 * shaped `Constr(0, [_])`, which `ProtocolSettings` is.
 */
export function settingsScriptFor(deployment: SettingsDeployment) {
  return settingsTypedScript(settingsParams(deployment));
}

/** The settings NFT and address every pool's `kin_pool` validator reads. */
export function settingsRefFor(
  deployment: SettingsDeployment,
  networkId: number,
): SettingsRef {
  const script = settingsScriptFor(deployment);
  return {
    policyId: resolveScriptHash(script.code, script.version),
    tokenName: SETTINGS_TOKEN_NAME,
    address: settingsScriptAddress(script, networkId),
  };
}

/**
 * `ProtocolSettings { params: ProtocolParams { pause_protocol, fee_bps,
 * fee_key } }` as Plutus data: `Constr 0 [Constr 0 [Bool, Int, Bytes]]`, where
 * `False` is `Constr 0 []` and `True` is `Constr 1 []`. The outer single-field
 * record is the shape the library's `settings_typed` validator requires.
 */
export function protocolSettingsData(params: KinParams): Data {
  if (!Number.isInteger(params.feeBps) || params.feeBps < 0 || params.feeBps > 10_000) {
    throw new Error(`feeBps must be a whole number from 0 to 10000, got ${params.feeBps}`);
  }
  if (!/^[0-9a-f]{56}$/.test(params.feeKeyHash)) {
    throw new Error("feeKeyHash must be a 28-byte key hash in hex");
  }
  return mConStr0([
    mConStr0([
      params.paused ? mConStr1([]) : mConStr0([]),
      params.feeBps,
      params.feeKeyHash,
    ]),
  ]);
}

type PlutusJson = {
  constructor?: number | bigint;
  fields?: PlutusJson[];
  int?: number | bigint;
};

/**
 * A Plutus constructor index, or null for any other value. Every JS object
 * inherits a `constructor` property, so check its type, not its presence.
 */
function constrIndex(value: PlutusJson | undefined): number | null {
  const index = value?.constructor;
  return typeof index === "number" || typeof index === "bigint" ? Number(index) : null;
}

function decodeParams(value: PlutusJson | undefined): KinParams {
  const inner = value?.fields?.[0] as (PlutusJson & { bytes?: string }) | undefined;
  const [flag, fee, key] = (inner?.fields ?? []) as (PlutusJson & { bytes?: string })[];
  const pausedIndex = constrIndex(flag);
  if (
    constrIndex(value) !== 0 ||
    constrIndex(inner) !== 0 ||
    (pausedIndex !== 0 && pausedIndex !== 1) ||
    fee?.int === undefined ||
    typeof key?.bytes !== "string"
  ) {
    throw new Error("Settings value is not a ProtocolSettings record");
  }
  return { paused: pausedIndex === 1, feeBps: Number(fee.int), feeKeyHash: key.bytes };
}

/** Plutus `Option`: `Constr 0 [x]` is Some(x), `Constr 1 []` is None. */
function decodeOption(value: PlutusJson | undefined): PlutusJson | null {
  return constrIndex(value) === 0 ? (value?.fields?.[0] ?? null) : null;
}

/** Decode the Settings UTxO's inline datum. */
export function decodeSettings(datumCbor: string): {
  state: SettingsState;
  datum: SettingsDatum;
} {
  const json = deserializeDatum<PlutusJson>(datumCbor);
  const [current, next, nextApply] = json.fields ?? [];
  const params = decodeParams(current);
  const nextValue = decodeOption(next);
  const nextApplyValue = decodeOption(nextApply);
  const pending =
    nextValue && nextApplyValue?.int !== undefined
      ? { params: decodeParams(nextValue), applyAfter: Number(nextApplyValue.int) }
      : null;
  return {
    state: { params, pending },
    datum: {
      current: protocolSettingsData(params),
      next: pending ? protocolSettingsData(pending.params) : null,
      nextApply: pending ? pending.applyAfter : null,
    },
  };
}

/** The payment key hash behind a change address. */
function paymentKeyHash(address: string): string {
  const { pubKeyHash } = deserializeAddress(address);
  if (!pubKeyHash) throw new Error("The wallet's change address has no payment key");
  return pubKeyHash;
}

export type SettingsInput = {
  /**
   * Reads chain state (UTxOs, protocol parameters, cost models) and submits.
   * Give the wallet the same provider object (see `KinPoolProvider`).
   */
  provider: KinPoolProvider;
  /** The wallet that pays, signs, and holds the key that may change Settings. */
  wallet: TxWallet;
  /**
   * "preview", "preprod", "mainnet", or a devnet's `customNetwork(...)` (see
   * `resolveNetwork` in ./node.ts). Its slot clock turns the propose/apply
   * validity ranges into slots, and the local evaluator runs the scripts on it.
   */
  network: NetworkInput;
};

/**
 * Build the transaction that launches a new Settings instance owned by the
 * wallet's key: it spends a wallet UTxO as the one-shot seed, mints the settings
 * NFT and locks it with `params` (default: live, a 1% fee paid to the wallet's
 * own key). Returns the built, UNSIGNED
 * transaction (`await built.sign()` then `await built.submit()`) and the
 * deployment to persist once it is submitted.
 */
export async function launchSettings(
  input: SettingsInput & { applyDelay?: number; params?: Partial<KinParams> },
): Promise<{ built: BuiltTx; deployment: SettingsDeployment }> {
  const builder = new TxBuilder({ network: input.network, provider: input.provider });
  const { utxos, changeAddress } = await builder.readPayer(input.wallet);
  const seed = utxos[0];
  if (seed === undefined) throw new Error("No UTxOs found in wallet");

  const authKeyHash = paymentKeyHash(changeAddress);
  const deployment: SettingsDeployment = {
    seedUtxo: { txHash: seed.txHash, outputIndex: seed.outputIndex },
    authKeyHash,
    applyDelay: input.applyDelay ?? 0,
  };

  const parts = launchParts({
    script: settingsScriptFor(deployment),
    seedUtxo: toMeshUtxo(seed),
    datum: {
      current: protocolSettingsData({
        paused: false,
        feeBps: DEFAULT_FEE_BPS,
        feeKeyHash: authKeyHash,
        ...input.params,
      }),
      next: null,
      nextApply: null,
    },
    applyAuth: { kind: "key", hash: authKeyHash },
    networkId: networkConfig(input.network).networkId === 1 ? 1 : 0,
    // Room for a pending proposal next to the current value: the continuation
    // output keeps this lovelace, and the larger datum needs more than the
    // library's default minimum.
    minUtxoLovelace: SETTINGS_UTXO_LOVELACE,
  });
  const built = await builder.build(parts, { payer: input.wallet });
  return { built, deployment };
}

/** A launched Settings instance: read it, propose a change, apply it. */
export class ProtocolSettings {
  readonly ref: SettingsRef;
  private readonly input: SettingsInput;
  private readonly deployment: SettingsDeployment;
  private readonly builder: TxBuilder;

  constructor(input: SettingsInput & { deployment: SettingsDeployment }) {
    this.input = input;
    this.deployment = input.deployment;
    this.ref = settingsRefFor(input.deployment, networkConfig(input.network).networkId);
    this.builder = new TxBuilder({ network: input.network, provider: input.provider });
  }

  /** The Settings UTxO and its decoded datum. */
  async fetch(): Promise<{ utxo: UTxO; state: SettingsState; datum: SettingsDatum }> {
    const utxos = await this.input.provider.fetchAddressUTxOs(
      this.ref.address,
      this.ref.policyId + this.ref.tokenName,
    );
    const utxo = utxos.find((u) => u.output.plutusData !== undefined);
    if (utxo === undefined) {
      throw new Error(
        `Settings UTxO not found at ${this.ref.address}. ` +
          "Launch it first (`just settings-init`).",
      );
    }
    return { utxo, ...decodeSettings(utxo.output.plutusData!) };
  }

  /** The current value and any pending proposal. */
  async read(): Promise<SettingsState> {
    return (await this.fetch()).state;
  }

  /**
   * Build the transaction that proposes new protocol parameters (merged over
   * the current ones), valid from `now` (default: the chain's). Returns the
   * built, UNSIGNED transaction and the earliest time (POSIX ms) it can be
   * applied.
   */
  async propose(
    change: Partial<KinParams>,
    now?: number,
  ): Promise<{ built: BuiltTx; applyAfter: number; params: KinParams }> {
    const validFrom = now ?? (await chainTime(this.input.provider));
    const { utxo, datum, state } = await this.fetch();
    const params = { ...state.params, ...change };
    const timing = {
      validFrom,
      applyDelay: this.deployment.applyDelay,
      ttlMs: PROPOSE_TTL_MS,
    };
    const parts = proposeParts({
      ...timing,
      script: settingsScriptFor(this.deployment),
      settingsUtxo: utxo,
      datum,
      newValue: protocolSettingsData(params),
      proposeAuth: { kind: "key", hash: this.deployment.authKeyHash },
    });
    const built = await this.builder.build(parts, { payer: this.input.wallet });
    return { built, applyAfter: proposalTiming(timing).nextApply, params };
  }

  /** Propose pausing (true) or unpausing (false) the protocol. */
  async proposePaused(
    paused: boolean,
    now?: number,
  ): Promise<{ built: BuiltTx; applyAfter: number; params: KinParams }> {
    return this.propose({ paused }, now);
  }

  /**
   * Build the transaction that makes the pending proposal current, valid from
   * `now` (default: the chain's). Fails if there is none, or if that time has
   * not reached its `applyAfter`. Returns the built, UNSIGNED transaction.
   */
  async apply(now?: number): Promise<BuiltTx> {
    const validFrom = now ?? (await chainTime(this.input.provider));
    const { utxo, datum } = await this.fetch();
    const parts = applyParts({
      script: settingsScriptFor(this.deployment),
      settingsUtxo: utxo,
      datum,
      validFrom,
      applyAuth: { kind: "key", hash: this.deployment.authKeyHash },
    });
    return this.builder.build(parts, { payer: this.input.wallet });
  }
}
