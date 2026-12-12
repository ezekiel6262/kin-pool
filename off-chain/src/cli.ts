import { writeFileSync } from "node:fs";

import { type BuiltTx, resolveScriptHash } from "@meshsdk/core";

import {
  approvalsNeeded,
  chainTime,
  claimStatus,
  evidenceText,
  formatPoolId,
  getBundledValidator,
  hasBundledBlueprint,
  type KinPoolContract,
  parsePoolId,
  type PoolConfig,
  type SeedUtxo,
} from "./contract.js";
import {
  createKinPoolContractFromEnv,
  createWalletFromEnv,
  DEPLOYMENT_FILE,
  type KinPoolEnv,
  loadDeployment,
  loadEnv,
  loadPools,
  POOLS_FILE,
  resolveNetwork,
  saveDeployment,
  savePool,
  topupOnDevnet,
  waitForTx,
  waitUntil,
} from "./node.js";
import { type KinParams, launchSettings } from "./settings.js";

// Runnable entry point for `just dev` / `npm start` and the Settings and pool
// commands. It submits real transactions when the blueprint is bundled and the
// required environment variables are present, and degrades to guidance
// otherwise.
//
//   npm start                                        # status
//   npx tsx src/cli.ts settings-init [delayMs] [feeBps]
//   npx tsx src/cli.ts pause | unpause | set-fee <bps>
//   npx tsx src/cli.ts create-pool <name> <premiumAda> <maxPayoutAda> <quorum%>
//                                  <voteWindowMin> <waitingMin> [initialAda] [curatorKeyHash]
//   npx tsx src/cli.ts show <pool>
//   npx tsx src/cli.ts join <pool>
//   npx tsx src/cli.ts claim <pool> <amountAda> <evidence>
//   npx tsx src/cli.ts vote <pool> <claimId> approve|reject
//   npx tsx src/cli.ts payout <pool> <claimId> [claimant address]
//   npx tsx src/cli.ts expire <pool> <claimId>
//   npx tsx src/cli.ts export-deployment <file>     # record scripts + pools (JSON)
//
// <pool> is a name saved in pools.json by create-pool, or a pool id
// <txhash>#<index> (the pool's seed UTxO).

const ADA = 1_000_000n;

const ada = (lovelace: bigint) => `${(Number(lovelace) / 1e6).toLocaleString("en-US")} ADA`;

function toLovelace(value: string, what: string): bigint {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) throw new Error(`${what} must be a positive ADA amount`);
  return BigInt(Math.round(n * 1e6));
}

function describeParams(p: KinParams): string {
  return `paused = ${p.paused}, fee = ${p.feeBps / 100}% to ${p.feeKeyHash}`;
}

async function printStatus(): Promise<void> {
  if (!hasBundledBlueprint()) {
    console.log("No blueprint bundled.");
    console.log("Build the on-chain component first:  just -f ../on-chain/Justfile build");
    return;
  }
  console.log(`Bundled kin_pool validator: ${getBundledValidator().length} hex chars`);

  const env = loadEnv();
  if (!env.ok) {
    console.log("To submit transactions, set the following (see .env.example):");
    for (const key of env.missing) console.log(`  - ${key}`);
    return;
  }

  const deployment = loadDeployment();
  if (deployment === null) {
    console.log("Environment ready. No Settings instance yet; launch one with:");
    console.log("  npx tsx src/cli.ts settings-init");
    return;
  }
  const { settings } = await createKinPoolContractFromEnv({ env: env.env, deployment });
  try {
    const state = await settings.read();
    console.log(`Settings: ${describeParams(state.params)}`);
    console.log(`  policy id: ${settings.ref.policyId}`);
    if (state.pending) {
      const at = new Date(state.pending.applyAfter).toISOString();
      console.log(`  pending: ${describeParams(state.pending.params)} (apply after ${at})`);
    }
  } catch (err) {
    console.log(err instanceof Error ? err.message : String(err));
  }
  const pools = loadPools();
  if (Object.keys(pools).length > 0) {
    console.log(`Pools (${POOLS_FILE}):`);
    for (const [name, seed] of Object.entries(pools)) {
      console.log(`  ${name}: ${formatPoolId(seed)}`);
    }
  }
}

function requireEnv(): KinPoolEnv {
  if (!hasBundledBlueprint()) {
    throw new Error("No blueprint bundled. Build on-chain first: just -f ../on-chain/Justfile build");
  }
  const env = loadEnv();
  if (!env.ok) {
    throw new Error(`Missing required configuration: ${env.missing.join(", ")}. See .env.example.`);
  }
  return env.env;
}

async function connect() {
  const env = requireEnv();
  const deployment = loadDeployment();
  if (deployment === null) {
    throw new Error(
      `No Settings instance (${DEPLOYMENT_FILE} missing). Launch one first: ` +
        "npx tsx src/cli.ts settings-init",
    );
  }
  const ctx = await createKinPoolContractFromEnv({ env, deployment });
  const address = await ctx.wallet.getChangeAddress();
  if (await topupOnDevnet(ctx.provider, address, "10000")) {
    console.log(`Funded ${address.slice(0, 20)}… from the devnet faucet.`);
  }
  return { ...ctx, address };
}

function resolvePool(ref: string | undefined): SeedUtxo {
  if (ref === undefined) throw new Error("Name a pool: a name from pools.json or <txhash>#<index>");
  const saved = loadPools()[ref];
  return saved ?? parsePoolId(ref);
}

/** Sign with the wallet, submit, wait for confirmation. */
async function submit(
  ctx: { provider: Parameters<typeof waitForTx>[0]; address: string },
  built: BuiltTx,
  what: string,
): Promise<string> {
  await built.sign();
  await built.submit();
  await waitForTx(ctx.provider, built.txHash, ctx.address);
  console.log(`${what}`);
  console.log(`  tx: ${built.txHash}`);
  return built.txHash;
}

async function settingsInit(applyDelay: number, feeBps: number): Promise<void> {
  const env = requireEnv();
  const { wallet, provider } = await createWalletFromEnv(env);
  const address = await wallet.getChangeAddress();
  if (await topupOnDevnet(provider, address, "10000")) {
    console.log(`Funded ${address.slice(0, 20)}… from the devnet faucet.`);
  }
  const { built, deployment } = await launchSettings({
    provider,
    wallet,
    network: await resolveNetwork(env, provider),
    applyDelay,
    params: { feeBps },
  });
  await submit({ provider, address }, built, "Settings launched (live, not paused).");
  saveDeployment(deployment);
  console.log(`  fee: ${feeBps / 100}% of each premium, paid to this wallet's key`);
  console.log(`  saved to ${DEPLOYMENT_FILE}; pools are bound to it.`);
}

async function changeSettings(change: Partial<KinParams>): Promise<void> {
  const ctx = await connect();
  const { settings, provider } = ctx;
  const state = await settings.read();
  const target = { ...state.params, ...change };
  const same = (a: KinParams, b: KinParams) =>
    a.paused === b.paused && a.feeBps === b.feeBps && a.feeKeyHash === b.feeKeyHash;
  if (same(state.params, target) && state.pending === null) {
    console.log(`Already ${describeParams(target)}; nothing to do.`);
    return;
  }
  let applyAfter: number;
  if (state.pending && same(state.pending.params, target)) {
    applyAfter = state.pending.applyAfter;
    console.log(`${describeParams(target)} is already proposed; applying it.`);
  } else {
    const proposal = await settings.propose(change);
    await submit(ctx, proposal.built, `Proposed: ${describeParams(target)}.`);
    applyAfter = proposal.applyAfter;
  }
  console.log(`Waiting until ${new Date(applyAfter).toISOString()} to apply it…`);
  await waitUntil(provider, applyAfter);
  await submit(ctx, await settings.apply(), `Applied: ${describeParams(target)}.`);
}

async function createPool(args: string[]): Promise<void> {
  const [name, premium, maxPayout, quorum, windowMin, waitingMin, initial, curator] = args;
  if (waitingMin === undefined) {
    throw new Error(
      "usage: create-pool <name> <premiumAda> <maxPayoutAda> <quorum%> <voteWindowMin> <waitingMin> [initialAda] [curatorKeyHash]",
    );
  }
  const config: PoolConfig = {
    premium: toLovelace(premium!, "premium"),
    maxPayout: toLovelace(maxPayout!, "max payout"),
    quorumBps: Math.round(Number(quorum) * 100),
    voteWindowMs: Math.round(Number(windowMin) * 60_000),
    waitingPeriodMs: Math.round(Number(waitingMin) * 60_000),
    curator: curator ?? null,
  };
  const ctx = await connect();
  const { built, pool } = await ctx.contract.createPool(config, {
    name: name!,
    initialLovelace: initial ? toLovelace(initial, "initial funds") : 5n * ADA,
  });
  await submit(ctx, built, `Pool "${name}" created.`);
  savePool(name!, pool.seed);
  console.log(`  pool id:   ${formatPoolId(pool.seed)}`);
  console.log(`  policy id: ${pool.policyId}`);
  console.log(`  address:   ${pool.address}`);
  console.log(`  saved to ${POOLS_FILE} as "${name}".`);
}

async function show(contract: KinPoolContract, seed: SeedUtxo, now: number): Promise<void> {
  const pool = await contract.fetchPool(seed);
  if (pool === undefined) throw new Error(`Pool ${formatPoolId(seed)} not found on chain`);
  const { config, members, claims } = pool.datum;
  console.log(`Pool ${formatPoolId(seed)}`);
  console.log(`  policy id: ${pool.policyId}`);
  console.log(`  address:   ${pool.address}`);
  console.log(`  balance:   ${ada(pool.balance)}`);
  console.log(
    `  rules:     premium ${ada(config.premium)}, max payout ${ada(config.maxPayout)}, ` +
      `quorum ${config.quorumBps / 100}%, vote window ${config.voteWindowMs / 60_000} min, ` +
      `waiting ${config.waitingPeriodMs / 60_000} min` +
      (config.curator ? `, curator ${config.curator}` : ""),
  );
  console.log(`  members (${members.length}):`);
  for (const m of members) console.log(`    ${m.key}  joined ${new Date(m.joinedAt).toISOString()}`);
  console.log(`  open claims (${claims.length}):`);
  for (const c of claims) {
    console.log(
      `    #${c.id} ${ada(c.amount)} by ${c.claimant.slice(0, 12)}… — ${claimStatus(pool.datum, c, now)}, ` +
        `${c.approvals.length}/${approvalsNeeded(pool.datum, c)} approvals, ${c.rejections.length} rejections, ` +
        `deadline ${new Date(c.deadline).toISOString()}`,
    );
    console.log(`       evidence: ${evidenceText(c.evidence)}`);
  }
}

/**
 * Write the deployment record the frontend and the README use: the Settings
 * instance, the unparameterised validator, and every saved pool's id, policy id
 * and script address.
 */
async function exportDeployment(file: string): Promise<void> {
  const { contract, settings, provider } = await connect();
  const deployment = loadDeployment()!;
  const validator = getBundledValidator();
  const pools = [];
  for (const [name, seed] of Object.entries(loadPools())) {
    const pool = await contract.fetchPool(seed);
    if (pool === undefined) continue;
    pools.push({
      name,
      id: formatPoolId(seed),
      policyId: pool.policyId,
      address: pool.address,
      stateToken: pool.unit,
    });
  }
  const record = {
    network: loadEnv().ok ? (loadEnv() as { env: KinPoolEnv }).env.network : "preprod",
    exportedAt: new Date(await chainTime(provider)).toISOString(),
    settings: deployment,
    settingsInstance: {
      policyId: settings.ref.policyId,
      tokenName: settings.ref.tokenName,
      address: settings.ref.address,
    },
    validator: {
      title: "kin_pool.kin_pool (mint + spend), unparameterised",
      hash: resolveScriptHash(validator, "V3"),
      compiledCode: validator,
    },
    pools,
  };
  writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`);
  console.log(`Wrote ${file}: Settings ${settings.ref.policyId}, ${pools.length} pool(s).`);
}

function claimId(value: string | undefined): number {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id < 0) throw new Error("claimId must be a whole number");
  return id;
}

async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);

  switch (command) {
    case undefined:
    case "status":
      await printStatus();
      break;
    case "settings-init": {
      const delay = Number(args[0] ?? "0");
      const feeBps = Number(args[1] ?? "100");
      if (!Number.isSafeInteger(delay) || delay < 0 || !Number.isSafeInteger(feeBps)) {
        throw new Error("usage: settings-init [applyDelayMs] [feeBps]");
      }
      await settingsInit(delay, feeBps);
      break;
    }
    case "pause":
      await changeSettings({ paused: true });
      break;
    case "unpause":
      await changeSettings({ paused: false });
      break;
    case "set-fee":
      await changeSettings({ feeBps: Number(args[0]) });
      break;
    case "create-pool":
      await createPool(args);
      break;
    case "show": {
      const { contract, provider } = await connect();
      await show(contract, resolvePool(args[0]), await chainTime(provider));
      break;
    }
    case "join": {
      const ctx = await connect();
      await submit(ctx, await ctx.contract.join(resolvePool(args[0])), "Joined the pool.");
      break;
    }
    case "claim": {
      if (args.length < 3) throw new Error("usage: claim <pool> <amountAda> <evidence>");
      const ctx = await connect();
      const built = await ctx.contract.fileClaim(
        resolvePool(args[0]),
        toLovelace(args[1]!, "amount"),
        args.slice(2).join(" "),
      );
      await submit(ctx, built, "Claim filed.");
      break;
    }
    case "vote": {
      const choice = args[2];
      if (choice !== "approve" && choice !== "reject") {
        throw new Error("usage: vote <pool> <claimId> approve|reject");
      }
      const ctx = await connect();
      const built = await ctx.contract.vote(resolvePool(args[0]), claimId(args[1]), choice === "approve");
      await submit(ctx, built, `Voted to ${choice} claim #${args[1]}.`);
      break;
    }
    case "payout": {
      const ctx = await connect();
      const built = await ctx.contract.payout(resolvePool(args[0]), claimId(args[1]), {
        to: args[2],
      });
      await submit(ctx, built, `Claim #${args[1]} paid out.`);
      break;
    }
    case "expire": {
      const ctx = await connect();
      const built = await ctx.contract.expire(resolvePool(args[0]), claimId(args[1]));
      await submit(ctx, built, `Claim #${args[1]} expired.`);
      break;
    }
    case "export-deployment":
      await exportDeployment(args[0] ?? "../deployments/preprod.json");
      break;
    default:
      throw new Error(
        `Unknown command "${command}". Use: status | settings-init | pause | unpause | ` +
          "set-fee | create-pool | show | join | claim | vote | payout | expire | export-deployment",
      );
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
