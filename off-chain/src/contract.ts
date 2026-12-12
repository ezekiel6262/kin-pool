import {
  applyParamsToScript,
  builtinByteString,
  BuiltTx,
  deserializeAddress,
  deserializeDatum,
  guard,
  IFetcher,
  ISubmitter,
  mConStr,
  mConStr0,
  mConStr1,
  metadata,
  mint,
  NetworkInput,
  networkConfig,
  output,
  outputReference,
  pubKeyAddress,
  referenceInput,
  resolveScriptHash,
  serializeAddressObj,
  spend,
  stringToHex,
  TxBuilder,
  TxWallet,
  UTxO,
  validity,
  type Data,
} from "@meshsdk/core";

import { bundledBlueprint } from "./blueprint.generated.js";

// Core, framework-agnostic bindings for the Kin Pool protocol: a community
// insurance pool. This module has no Node-only dependencies (no `fs`), so it is
// safe to import in a browser frontend as well as a backend. The on-chain
// blueprint is bundled in at build time from ../blueprint/plutus.json (see
// scripts/bundle-blueprint.mjs), so the contract always knows its validator.
//
// One validator, `kin_pool`, is both the pool's one-shot minting policy (its
// state token KINPOOL) and the spending validator of the pool UTxO. It is
// parameterised by a seed UTxO and the contracts-library Settings instance it
// reads (pause flag + protocol fee). See ../../spec/kin-pool.md.

/** Plutus language version the on-chain validator is compiled to. */
export const LANGUAGE_VERSION = "V3" as const;

/** Asset name of the pool state token. */
export const POOL_TOKEN_NAME = "KINPOOL";
export const POOL_TOKEN_NAME_HEX = stringToHex(POOL_TOKEN_NAME);

/** Metadata label on pool-creation transactions, so pools can be discovered. */
export const POOL_METADATA_LABEL = 8484;

/** Longest evidence reference a claim may carry (bytes), as on chain. */
export const MAX_EVIDENCE_BYTES = 128;

/**
 * How long time-sensitive transactions stay valid by default. It must outlast
 * block production and submission, and stay short: a member's `joined_at` is
 * the end of their join's window. (A devnet with short epochs needs less: the
 * node cannot convert times past its forecast horizon.)
 */
export const TX_TTL_MS = 3 * 60_000;

/**
 * Floor for outputs this library creates to a key (fee and payout outputs):
 * enough for the ledger's minimum UTxO value with a small inline datum. The
 * validator only checks a lower bound, so paying more is fine; the payer
 * covers the difference.
 */
export const MIN_OUTPUT_LOVELACE = 1_500_000n;

/**
 * Shape of the CIP-57 blueprint produced by the on-chain `aiken build`. Only
 * the fields this library reads are named.
 */
export type Blueprint = {
  validators: { title: string; compiledCode: string; [key: string]: unknown }[];
  [key: string]: unknown;
};

// Aiken prefixes validator titles with their module name, e.g.
// "kin_pool.kin_pool.spend". We match on the "<validator>.<purpose>" suffix.
export function findValidator(blueprint: Blueprint, suffix: string): string {
  const validator = blueprint.validators.find(
    (v) => v.title === suffix || v.title.endsWith(`.${suffix}`),
  );
  if (!validator) {
    const known = blueprint.validators.map((v) => v.title).join(", ");
    throw new Error(`Validator "${suffix}" not found in blueprint. Available: ${known}`);
  }
  return validator.compiledCode;
}

/** The blueprint inlined at build time, or null if none was bundled. */
export { bundledBlueprint };

/** Whether a blueprint was bundled into this build. */
export function hasBundledBlueprint(): boolean {
  return bundledBlueprint !== null;
}

/**
 * The unparameterised `kin_pool` validator bundled at build time. Throws if
 * none was bundled — build the on-chain component and run the off-chain
 * `just build`.
 */
export function getBundledValidator(): string {
  if (bundledBlueprint === null) {
    throw new Error(
      "No blueprint was bundled into this build. Build the on-chain component " +
        "(its `just build` writes ../blueprint/plutus.json), then run the " +
        "off-chain `just build`.",
    );
  }
  return findValidator(bundledBlueprint, "kin_pool.spend");
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** Reads chain state and submits. Every Mesh provider is both. */
export type KinPoolProvider = IFetcher & ISubmitter;

/** The Settings instance a pool is bound to (see `settingsRefFor`). */
export type SettingsRef = {
  policyId: string;
  /** Hex asset name of the settings NFT. */
  tokenName: string;
  address: string;
};

/** A UTxO reference. */
export type SeedUtxo = { txHash: string; outputIndex: number };

/** The rules a pool is created with (lovelace and POSIX ms). */
export type PoolConfig = {
  premium: bigint;
  maxPayout: bigint;
  /** Quorum in basis points, 1..10000 (6000 = 60%). */
  quorumBps: number;
  voteWindowMs: number;
  waitingPeriodMs: number;
  /** Key hash that must co-sign joins (invite-only pool), or null. */
  curator: string | null;
};

export type Member = { key: string; joinedAt: number };

export type Claim = {
  id: number;
  claimant: string;
  amount: bigint;
  /** Evidence reference as hex bytes (see `evidenceText`). */
  evidence: string;
  filedAt: number;
  deadline: number;
  approvals: string[];
  rejections: string[];
};

export type PoolDatum = {
  config: PoolConfig;
  members: Member[];
  claims: Claim[];
  nextClaimId: number;
};

/** Everything that identifies one pool on chain. */
export type PoolScripts = {
  seed: SeedUtxo;
  /** The parameterised validator (CBOR hex). */
  script: string;
  /** Script hash = policy id of the state token = the pool's id. */
  policyId: string;
  /** The pool's script address. */
  address: string;
  /** Asset unit of the state token. */
  unit: string;
};

/** A pool as read from chain. */
export type PoolState = PoolScripts & {
  utxo: UTxO;
  datum: PoolDatum;
  /** Lovelace held by the pool. */
  balance: bigint;
};

/** Where a claim stands. */
export type ClaimStatus =
  | "voting" // inside the vote window, quorum not yet reached
  | "approved" // quorum reached: anyone can pay it out
  | "expired"; // window closed without quorum: anyone can expire it

// ---------------------------------------------------------------------------
// Plutus data encoding / decoding
// ---------------------------------------------------------------------------

const optionData = (value: string | null): Data =>
  value === null ? mConStr1([]) : mConStr0([value]);

const boolData = (value: boolean): Data => (value ? mConStr1([]) : mConStr0([]));

export function poolConfigData(c: PoolConfig): Data {
  return mConStr0([
    c.premium,
    c.maxPayout,
    c.quorumBps,
    c.voteWindowMs,
    c.waitingPeriodMs,
    optionData(c.curator),
  ]);
}

export function claimData(c: Claim): Data {
  return mConStr0([
    c.id,
    c.claimant,
    c.amount,
    c.evidence,
    c.filedAt,
    c.deadline,
    c.approvals,
    c.rejections,
  ]);
}

export function poolDatumData(d: PoolDatum): Data {
  return mConStr0([
    poolConfigData(d.config),
    d.members.map((m) => mConStr0([m.key, m.joinedAt])),
    d.claims.map(claimData),
    d.nextClaimId,
  ]);
}

type Json = {
  constructor?: number | bigint;
  fields?: Json[];
  int?: number | bigint;
  bytes?: string;
  list?: Json[];
};

function asConstr(j: Json | undefined, index: number, arity: number): Json[] {
  if (j === undefined || typeof j.constructor !== "number" && typeof j.constructor !== "bigint") {
    throw new Error("Pool datum: expected a constructor");
  }
  if (Number(j.constructor) !== index || (j.fields ?? []).length !== arity) {
    throw new Error(`Pool datum: expected constructor ${index} with ${arity} fields`);
  }
  return j.fields!;
}
const asInt = (j: Json | undefined): bigint => {
  if (j?.int === undefined) throw new Error("Pool datum: expected an integer");
  return BigInt(j.int);
};
const asBytes = (j: Json | undefined): string => {
  if (typeof j?.bytes !== "string") throw new Error("Pool datum: expected bytes");
  return j.bytes;
};
const asList = (j: Json | undefined): Json[] => {
  if (!Array.isArray(j?.list)) throw new Error("Pool datum: expected a list");
  return j!.list!;
};

/** Decode a pool UTxO's inline datum (CBOR hex). */
export function decodePoolDatum(cbor: string): PoolDatum {
  const json = deserializeDatum<Json>(cbor);
  const [config, members, claims, next] = asConstr(json, 0, 4);
  const [premium, maxPayout, quorum, window, waiting, curator] = asConstr(config, 0, 6);
  const curatorIndex = Number(curator?.constructor);
  return {
    config: {
      premium: asInt(premium),
      maxPayout: asInt(maxPayout),
      quorumBps: Number(asInt(quorum)),
      voteWindowMs: Number(asInt(window)),
      waitingPeriodMs: Number(asInt(waiting)),
      curator: curatorIndex === 0 ? asBytes(asConstr(curator, 0, 1)[0]) : null,
    },
    members: asList(members).map((m) => {
      const [key, joinedAt] = asConstr(m, 0, 2);
      return { key: asBytes(key), joinedAt: Number(asInt(joinedAt)) };
    }),
    claims: asList(claims).map((c) => {
      const [id, claimant, amount, evidence, filedAt, deadline, approvals, rejections] =
        asConstr(c, 0, 8);
      return {
        id: Number(asInt(id)),
        claimant: asBytes(claimant),
        amount: asInt(amount),
        evidence: asBytes(evidence),
        filedAt: Number(asInt(filedAt)),
        deadline: Number(asInt(deadline)),
        approvals: asList(approvals).map(asBytes),
        rejections: asList(rejections).map(asBytes),
      };
    }),
    nextClaimId: Number(asInt(next)),
  };
}

/** Redeemers of the `kin_pool` spend purpose, in constructor order. */
export const redeemers = {
  join: (member: string): Data => mConStr(0, [member]),
  fileClaim: (claimant: string, amount: bigint, evidenceHex: string): Data =>
    mConStr(1, [claimant, amount, evidenceHex]),
  vote: (claimId: number, voter: string, approve: boolean): Data =>
    mConStr(2, [claimId, voter, boolData(approve)]),
  payout: (claimId: number): Data => mConStr(3, [claimId]),
  expire: (claimId: number): Data => mConStr(4, [claimId]),
  createPool: (): Data => mConStr0([]),
};

/** Inline datum on a claim's payout output: `PayoutTag { pool, claim_id }`. */
export const payoutTag = (policyId: string, claimId: number): Data =>
  mConStr0([policyId, claimId]);

// ---------------------------------------------------------------------------
// Pure protocol rules (mirrors of the on-chain checks, for UIs and tests)
// ---------------------------------------------------------------------------

export function isEligibleVoter(member: Member, claim: Claim): boolean {
  return member.joinedAt < claim.filedAt && member.key !== claim.claimant;
}

export function eligibleVoters(datum: PoolDatum, claim: Claim): number {
  return datum.members.filter((m) => isEligibleVoter(m, claim)).length;
}

/** Approvals needed for `claim` to pass, or Infinity if no one can vote. */
export function approvalsNeeded(datum: PoolDatum, claim: Claim): number {
  const eligible = eligibleVoters(datum, claim);
  if (eligible === 0) return Infinity;
  return Math.ceil((datum.config.quorumBps * eligible) / 10_000);
}

export function isApproved(datum: PoolDatum, claim: Claim): boolean {
  const eligible = eligibleVoters(datum, claim);
  return eligible > 0 && claim.approvals.length * 10_000 >= datum.config.quorumBps * eligible;
}

export function claimStatus(datum: PoolDatum, claim: Claim, now: number): ClaimStatus {
  if (isApproved(datum, claim)) return "approved";
  return now > claim.deadline ? "expired" : "voting";
}

/** The protocol fee owed on a premium (rounded down, as on chain). */
export function protocolFee(premium: bigint, feeBps: number): bigint {
  return (premium * BigInt(feeBps)) / 10_000n;
}

/** Validate pool rules before creating a pool (the validator checks the same). */
export function validatePoolConfig(c: PoolConfig): string[] {
  const errors: string[] = [];
  if (c.premium <= 0n) errors.push("premium must be positive");
  if (c.maxPayout <= 0n) errors.push("max payout must be positive");
  if (!Number.isInteger(c.quorumBps) || c.quorumBps < 1 || c.quorumBps > 10_000)
    errors.push("quorum must be between 0.01% and 100%");
  if (!(c.voteWindowMs > 0)) errors.push("vote window must be positive");
  if (!(c.waitingPeriodMs >= 0)) errors.push("waiting period cannot be negative");
  if (c.curator !== null && !/^[0-9a-f]{56}$/.test(c.curator))
    errors.push("curator must be a 28-byte key hash in hex");
  return errors;
}

/** Evidence text (a URL, an IPFS CID, a note) as the hex bytes stored on chain. */
export function evidenceHex(text: string): string {
  const hex = stringToHex(text);
  if (hex.length / 2 > MAX_EVIDENCE_BYTES) {
    throw new Error(`Evidence is limited to ${MAX_EVIDENCE_BYTES} bytes`);
  }
  return hex;
}

/** Decode stored evidence bytes back to text (best effort). */
export function evidenceText(hex: string): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(
      Uint8Array.from(hex.match(/../g) ?? [], (b) => parseInt(b, 16)),
    );
  } catch {
    return hex;
  }
}

/** The payment key hash behind an address. */
export function paymentKeyHash(address: string): string {
  const { pubKeyHash } = deserializeAddress(address);
  if (!pubKeyHash) throw new Error(`Address ${address} has no payment key`);
  return pubKeyHash;
}

/** "txhash#index" ↔ SeedUtxo, the short form used to share a pool. */
export function formatPoolId(seed: SeedUtxo): string {
  return `${seed.txHash}#${seed.outputIndex}`;
}
export function parsePoolId(id: string): SeedUtxo {
  const m = /^([0-9a-f]{64})#(\d+)$/.exec(id.trim());
  if (!m) throw new Error(`Not a pool id (expected <txhash>#<index>): ${id}`);
  return { txHash: m[1]!, outputIndex: Number(m[2]) };
}

// ---------------------------------------------------------------------------
// Time: the validator reads the validity range, so pick slot-aligned bounds
// whose POSIX value the script sees exactly.
// ---------------------------------------------------------------------------

function slotConfig(network: NetworkInput) {
  const { slotConfig } = networkConfig(network);
  return { zeroTime: Number(slotConfig.zeroTime), slotLength: Number(slotConfig.slotLength) };
}

/** The start of the slot containing `time` (POSIX ms). */
export function alignToSlot(network: NetworkInput, time: number): number {
  const { zeroTime, slotLength } = slotConfig(network);
  return zeroTime + Math.floor((time - zeroTime) / slotLength) * slotLength;
}

/** The chain's "now": the latest block's time (POSIX ms). */
export async function chainTime(fetcher: IFetcher): Promise<number> {
  // Blockfrost and Yaci serve the latest block at `blocks/latest`; Koios
  // serves it at `tip` (an array, with `block_time` in seconds).
  let blockfrostError: unknown;
  try {
    const block = await fetcher.get("blocks/latest");
    if (block && Number.isFinite(Number(block.time))) return Number(block.time) * 1000;
  } catch (err) {
    blockfrostError = err;
  }
  try {
    const tip = await fetcher.get("tip");
    const time = Number((Array.isArray(tip) ? tip[0] : tip)?.block_time);
    if (Number.isFinite(time)) return time * 1000;
  } catch {
    // fall through
  }
  throw blockfrostError ?? new Error("could not read the chain tip from the provider");
}

// ---------------------------------------------------------------------------
// The contract
// ---------------------------------------------------------------------------

export type KinPoolContractInput = {
  /** Reads chain state (UTxOs, protocol parameters) and submits. */
  provider: KinPoolProvider;
  /** "preview" | "preprod" | "mainnet" | a devnet's `customNetwork(...)`. */
  network: NetworkInput;
  /** The wallet that pays, signs and acts (member, voter, creator). */
  wallet: TxWallet;
  /** The Settings instance pools are bound to. */
  settings: SettingsRef;
  /** Validity window of time-sensitive transactions (default `TX_TTL_MS`). */
  ttlMs?: number;
  /**
   * The unparameterised `kin_pool` validator to use instead of the bundled
   * blueprint's, e.g. the one recorded in deployments/preprod.json, so a
   * frontend always talks to exactly the deployed script.
   */
  compiledCode?: string;
};

/** The protocol parameters as a pool transaction needs them. */
export type LiveParams = { paused: boolean; feeBps: number; feeKeyHash: string };

export class KinPoolContract {
  readonly network: NetworkInput;
  readonly settings: SettingsRef;
  private readonly provider: KinPoolProvider;
  private readonly wallet: TxWallet;
  private readonly builder: TxBuilder;
  private readonly compiledCode: string;
  private readonly networkId: 0 | 1;
  private readonly ttlMs: number;

  constructor(input: KinPoolContractInput) {
    this.ttlMs = input.ttlMs ?? TX_TTL_MS;
    this.provider = input.provider;
    this.wallet = input.wallet;
    this.settings = input.settings;
    this.network = input.network;
    this.networkId = networkConfig(input.network).networkId === 1 ? 1 : 0;
    this.builder = new TxBuilder({ network: input.network, provider: input.provider });
    this.compiledCode = input.compiledCode ?? getBundledValidator();
  }

  /**
   * The parameterised validator, policy id and address of the pool seeded by
   * `seed`. Pure: no wallet or network access.
   */
  scriptsFor(seed: SeedUtxo): PoolScripts {
    const script = applyParamsToScript(
      this.compiledCode,
      [
        outputReference(seed.txHash, seed.outputIndex),
        builtinByteString(this.settings.policyId),
        builtinByteString(this.settings.tokenName),
      ],
      "JSON",
    );
    const policyId = resolveScriptHash(script, LANGUAGE_VERSION);
    return {
      seed,
      script,
      policyId,
      address: this.builder.scriptAddress({ code: script, version: LANGUAGE_VERSION }),
      unit: policyId + POOL_TOKEN_NAME_HEX,
    };
  }

  /** The enterprise address of a payment key hash on this network. */
  keyAddress(keyHash: string): string {
    return serializeAddressObj(pubKeyAddress(keyHash), this.networkId);
  }

  /** The acting wallet's payment key hash. */
  async walletKey(): Promise<string> {
    const { changeAddress } = await this.builder.readPayer(this.wallet);
    return paymentKeyHash(changeAddress);
  }

  /** Read the pool seeded by `seed`, or undefined if it is not on chain. */
  async fetchPool(seed: SeedUtxo): Promise<PoolState | undefined> {
    const scripts = this.scriptsFor(seed);
    const utxos = await this.provider.fetchAddressUTxOs(scripts.address, scripts.unit);
    const utxo = utxos.find(
      (u) => u.output.plutusData !== undefined &&
        u.output.amount.some((a) => a.unit === scripts.unit && a.quantity === "1"),
    );
    if (utxo === undefined) return undefined;
    const lovelace = utxo.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0";
    return {
      ...scripts,
      utxo,
      datum: decodePoolDatum(utxo.output.plutusData!),
      balance: BigInt(lovelace),
    };
  }

  private async requirePool(seed: SeedUtxo): Promise<PoolState> {
    const pool = await this.fetchPool(seed);
    if (pool === undefined) throw new Error(`Pool ${formatPoolId(seed)} not found on chain`);
    return pool;
  }

  /** The Settings UTxO (reference input) and its decoded parameters. */
  async fetchSettings(): Promise<{ utxo: UTxO; params: LiveParams }> {
    const utxos = await this.provider.fetchAddressUTxOs(
      this.settings.address,
      this.settings.policyId + this.settings.tokenName,
    );
    const utxo = utxos.find((u) => u.output.plutusData !== undefined);
    if (utxo === undefined) {
      throw new Error(
        `Settings UTxO not found at ${this.settings.address}. ` +
          "Launch the Settings instance first (`just settings-init`).",
      );
    }
    // SettingsDatum { current: ProtocolSettings { params: { paused, fee_bps, fee_key } }, .. }
    const json = deserializeDatum<Json>(utxo.output.plutusData!);
    const [params] = asConstr(asConstr(json, 0, 3)[0], 0, 1);
    const [paused, fee, key] = asConstr(params, 0, 3);
    return {
      utxo,
      params: {
        paused: Number(paused?.constructor) === 1,
        feeBps: Number(asInt(fee)),
        feeKeyHash: asBytes(key),
      },
    };
  }

  private poolScript(pool: PoolScripts) {
    return { code: pool.script, version: LANGUAGE_VERSION };
  }

  /** The pool output of a transaction: same address, state token, new datum. */
  private poolOutput(pool: PoolState, datum: PoolDatum, lovelace: bigint) {
    return output({
      address: pool.utxo.output.address,
      value: { lovelace, [pool.unit]: 1n },
      datum: { type: "inline", data: poolDatumData(datum) },
      label: "pool",
    });
  }

  /**
   * Create a pool with `config` and `initialLovelace` (at least the minimum
   * UTxO value, e.g. 5 ADA) as its starting funds. `name` goes in the creation
   * transaction's metadata so frontends can list the pool. Returns the built,
   * UNSIGNED transaction and the new pool's scripts.
   */
  async createPool(
    config: PoolConfig,
    options: { name?: string; initialLovelace?: bigint } = {},
  ): Promise<{ built: BuiltTx; pool: PoolScripts }> {
    const errors = validatePoolConfig(config);
    if (errors.length > 0) throw new Error(`Invalid pool: ${errors.join("; ")}`);
    const { utxos } = await this.builder.readPayer(this.wallet);
    const seedUtxo = utxos[0];
    if (seedUtxo === undefined) throw new Error("No UTxOs found in wallet");
    const pool = this.scriptsFor({ txHash: seedUtxo.txHash, outputIndex: seedUtxo.outputIndex });
    const empty: PoolDatum = { config, members: [], claims: [], nextClaimId: 0 };
    const name = (options.name ?? "Kin Pool").slice(0, 64);

    const built = await this.builder.build(
      [
        spend.pubKey({ utxo: seedUtxo, label: "seed" }),
        mint.plutus({
          script: this.poolScript(pool),
          redeemer: { data: redeemers.createPool() },
          assets: { [POOL_TOKEN_NAME_HEX]: 1n },
        }),
        output({
          address: pool.address,
          value: { lovelace: options.initialLovelace ?? 5_000_000n, [pool.unit]: 1n },
          datum: { type: "inline", data: poolDatumData(empty) },
          label: "pool",
        }),
        metadata({
          metadataLabel: POOL_METADATA_LABEL,
          value: {
            name,
            pool: [seedUtxo.txHash.slice(0, 32), seedUtxo.txHash.slice(32), seedUtxo.outputIndex],
            settings: this.settings.policyId,
          },
        }),
      ],
      { payer: this.wallet },
    );
    return { built, pool };
  }

  /**
   * Join the pool: pay its premium in, and the protocol fee to the fee key.
   * For an invite-only pool, the curator must also sign the transaction
   * (`built.sign({ signers: [wallet, curatorWallet] })`).
   */
  async join(seed: SeedUtxo): Promise<BuiltTx> {
    const [pool, { utxo: settingsUtxo, params }, member, now] = await Promise.all([
      this.requirePool(seed),
      this.fetchSettings(),
      this.walletKey(),
      chainTime(this.provider),
    ]);
    if (params.paused) throw new Error("The protocol is paused: joining is disabled");
    if (pool.datum.members.some((m) => m.key === member)) {
      throw new Error("This wallet is already a member of the pool");
    }
    // The script records joined_at = the validity upper bound, so a short
    // window starts the membership (waiting period, voting rights) sooner.
    const until = alignToSlot(this.network, now + this.ttlMs);
    const next: PoolDatum = {
      ...pool.datum,
      members: [...pool.datum.members, { key: member, joinedAt: until }],
    };
    const fee = protocolFee(pool.datum.config.premium, params.feeBps);
    const parts = [
      spend.plutus({
        utxo: pool.utxo,
        script: this.poolScript(pool),
        redeemer: { data: redeemers.join(member) },
        label: "pool",
      }),
      this.poolOutput(pool, next, pool.balance + pool.datum.config.premium),
      referenceInput({ utxo: settingsUtxo, label: "settings" }),
      guard.pubKey({ keyHash: member }),
      validity({ until }),
    ];
    if (pool.datum.config.curator !== null) {
      parts.push(guard.pubKey({ keyHash: pool.datum.config.curator }));
    }
    if (fee > 0n) {
      parts.push(
        output({
          address: this.keyAddress(params.feeKeyHash),
          value: { lovelace: fee > MIN_OUTPUT_LOVELACE ? fee : MIN_OUTPUT_LOVELACE },
          datum: { type: "inline", data: pool.policyId },
          label: "protocolFee",
        }),
      );
    }
    return this.builder.build(parts, { payer: this.wallet });
  }

  /** File a claim for `amount` lovelace, backed by `evidence` (a URL, CID…). */
  async fileClaim(seed: SeedUtxo, amount: bigint, evidence: string): Promise<BuiltTx> {
    const [pool, { utxo: settingsUtxo, params }, claimant, now] = await Promise.all([
      this.requirePool(seed),
      this.fetchSettings(),
      this.walletKey(),
      chainTime(this.provider),
    ]);
    if (params.paused) throw new Error("The protocol is paused: claims are disabled");
    const { config } = pool.datum;
    const member = pool.datum.members.find((m) => m.key === claimant);
    if (member === undefined) throw new Error("Only members can file claims");
    // The script records filed_at = the validity lower bound.
    const from = alignToSlot(this.network, now);
    if (from < member.joinedAt + config.waitingPeriodMs) {
      throw new Error(
        `Still in the waiting period until ${new Date(member.joinedAt + config.waitingPeriodMs).toISOString()}`,
      );
    }
    if (amount <= 0n || amount > config.maxPayout) {
      throw new Error(`The amount must be between 1 lovelace and the pool's max payout`);
    }
    if (amount >= pool.balance) throw new Error("The pool cannot cover this amount");
    if (pool.datum.claims.some((c) => c.claimant === claimant)) {
      throw new Error("You already have an open claim in this pool");
    }
    const evidenceBytes = evidenceHex(evidence);
    const claim: Claim = {
      id: pool.datum.nextClaimId,
      claimant,
      amount,
      evidence: evidenceBytes,
      filedAt: from,
      deadline: from + config.voteWindowMs,
      approvals: [],
      rejections: [],
    };
    const next: PoolDatum = {
      ...pool.datum,
      claims: [...pool.datum.claims, claim],
      nextClaimId: pool.datum.nextClaimId + 1,
    };
    return this.builder.build(
      [
        spend.plutus({
          utxo: pool.utxo,
          script: this.poolScript(pool),
          redeemer: { data: redeemers.fileClaim(claimant, amount, evidenceBytes) },
          label: "pool",
        }),
        this.poolOutput(pool, next, pool.balance),
        referenceInput({ utxo: settingsUtxo, label: "settings" }),
        guard.pubKey({ keyHash: claimant }),
        validity({ from, until: from + this.ttlMs }),
      ],
      { payer: this.wallet },
    );
  }

  /** Approve (true) or reject (false) an open claim. */
  async vote(seed: SeedUtxo, claimId: number, approve: boolean): Promise<BuiltTx> {
    const [pool, voter, now] = await Promise.all([
      this.requirePool(seed),
      this.walletKey(),
      chainTime(this.provider),
    ]);
    const claim = pool.datum.claims.find((c) => c.id === claimId);
    if (claim === undefined) throw new Error(`No open claim #${claimId}`);
    const member = pool.datum.members.find((m) => m.key === voter);
    if (member === undefined || !isEligibleVoter(member, claim)) {
      throw new Error("This wallet cannot vote on this claim");
    }
    if (claim.approvals.includes(voter) || claim.rejections.includes(voter)) {
      throw new Error("You already voted on this claim");
    }
    const until = Math.min(alignToSlot(this.network, now + this.ttlMs), claim.deadline);
    if (until <= now) throw new Error("The vote window for this claim has closed");
    const updated: Claim = approve
      ? { ...claim, approvals: [voter, ...claim.approvals] }
      : { ...claim, rejections: [voter, ...claim.rejections] };
    const next: PoolDatum = {
      ...pool.datum,
      claims: pool.datum.claims.map((c) => (c.id === claimId ? updated : c)),
    };
    return this.builder.build(
      [
        spend.plutus({
          utxo: pool.utxo,
          script: this.poolScript(pool),
          redeemer: { data: redeemers.vote(claimId, voter, approve) },
          label: "pool",
        }),
        this.poolOutput(pool, next, pool.balance),
        guard.pubKey({ keyHash: voter }),
        validity({ until }),
      ],
      { payer: this.wallet },
    );
  }

  /**
   * Pay an approved claim to its claimant. Anyone can submit it.
   *
   * The validator checks only the payment key of the receiving address, so
   * `options.to` may be the claimant's full wallet address (with its stake
   * part), which is where wallets show the funds. Without it the payout goes
   * to the claimant key's enterprise address.
   */
  async payout(seed: SeedUtxo, claimId: number, options: { to?: string } = {}): Promise<BuiltTx> {
    const [pool, { utxo: settingsUtxo, params }] = await Promise.all([
      this.requirePool(seed),
      this.fetchSettings(),
    ]);
    if (params.paused) throw new Error("The protocol is paused: payouts are disabled");
    const claim = pool.datum.claims.find((c) => c.id === claimId);
    if (claim === undefined) throw new Error(`No open claim #${claimId}`);
    if (!isApproved(pool.datum, claim)) throw new Error("This claim has not reached quorum");
    const to = options.to ?? this.keyAddress(claim.claimant);
    if (options.to !== undefined) {
      const testnet = to.startsWith("addr_test");
      if (testnet !== (this.networkId === 0) || paymentKeyHash(to) !== claim.claimant) {
        throw new Error("The payout address must be the claimant's, on this network");
      }
    }
    const next: PoolDatum = {
      ...pool.datum,
      claims: pool.datum.claims.filter((c) => c.id !== claimId),
    };
    return this.builder.build(
      [
        spend.plutus({
          utxo: pool.utxo,
          script: this.poolScript(pool),
          redeemer: { data: redeemers.payout(claimId) },
          label: "pool",
        }),
        this.poolOutput(pool, next, pool.balance - claim.amount),
        output({
          address: to,
          value: {
            lovelace: claim.amount > MIN_OUTPUT_LOVELACE ? claim.amount : MIN_OUTPUT_LOVELACE,
          },
          datum: { type: "inline", data: payoutTag(pool.policyId, claimId) },
          label: "payout",
        }),
        referenceInput({ utxo: settingsUtxo, label: "settings" }),
      ],
      { payer: this.wallet },
    );
  }

  /** Close a claim whose vote window ended without quorum. Anyone can submit it. */
  async expire(seed: SeedUtxo, claimId: number): Promise<BuiltTx> {
    const [pool, now] = await Promise.all([this.requirePool(seed), chainTime(this.provider)]);
    const claim = pool.datum.claims.find((c) => c.id === claimId);
    if (claim === undefined) throw new Error(`No open claim #${claimId}`);
    if (isApproved(pool.datum, claim)) throw new Error("This claim is approved: pay it out");
    if (now <= claim.deadline) throw new Error("The vote window is still open");
    const next: PoolDatum = {
      ...pool.datum,
      claims: pool.datum.claims.filter((c) => c.id !== claimId),
    };
    return this.builder.build(
      [
        spend.plutus({
          utxo: pool.utxo,
          script: this.poolScript(pool),
          redeemer: { data: redeemers.expire(claimId) },
          label: "pool",
        }),
        this.poolOutput(pool, next, pool.balance),
        validity({ from: claim.deadline + 1 }),
      ],
      { payer: this.wallet },
    );
  }
}
