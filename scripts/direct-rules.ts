// Rules of scripts/direct.ts, the devnet CLI of the direct ladder. Pure
// functions, no RPC calls, so each has a test (client/test/direct-script.test.ts).
//
// The direct CLI never talks to mainnet: the RPC URL is checked BEFORE the
// first request (a mainnet URL never receives even one call), and the genesis
// hash the RPC reports is checked before anything is sent.

import { DEVNET_GENESIS_HASH, MAINNET_GENESIS_HASH } from "./network";

export type DirectCluster = "devnet" | "local";

const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

/**
 * Which cluster an RPC URL is, from the URL alone. Accepts a validator on this
 * machine, or a host whose name says devnet. Refuses anything that names
 * mainnet, and anything else (an unnamed host could be mainnet).
 */
export function checkDirectRpc(rpc: string): DirectCluster {
  let url: URL;
  try {
    url = new URL(rpc);
  } catch {
    throw new Error("--rpc is not a URL; nothing was sent.");
  }
  const host = url.hostname.toLowerCase();
  if (host.includes("mainnet")) throw new Error(`the direct CLI runs on devnet and local validators only, not ${host}; nothing was sent.`);
  if (LOCAL_HOSTS.has(host)) return "local";
  if (host.includes("devnet")) return "devnet";
  throw new Error(`the direct CLI accepts a local validator or an RPC whose host names devnet, not ${host}; nothing was sent.`);
}

/** After the genesis hash is known: a devnet URL must be devnet; nothing may be mainnet unless it is a local fork. */
export function checkDirectGenesis(cluster: DirectCluster, genesisHash: string): void {
  if (cluster === "devnet" && genesisHash !== DEVNET_GENESIS_HASH) {
    throw new Error(`this RPC does not report devnet's genesis hash (${genesisHash}); nothing was sent.`);
  }
  if (cluster === "local" && genesisHash === MAINNET_GENESIS_HASH) {
    // A local fork of mainnet on this machine: nothing leaves the machine.
    return;
  }
}

/** "1.5" (percent) -> 150 basis points; at most two decimals, 0 < x <= 100. */
export function percentToBps(text: string, what: string): number {
  const m = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(text.trim());
  if (!m) throw new Error(`${what} must be a percent with at most two decimals, e.g. 1.5`);
  const bps = Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0"));
  if (bps < 1 || bps > 10_000) throw new Error(`${what} must be above 0% and at most 100%`);
  return bps;
}

/** "--rungs 1,3,6" -> [100, 300, 600]; three, non-decreasing. */
export function parseRungs(text: string): [number, number, number] {
  const parts = text.split(",");
  if (parts.length !== 3) throw new Error("--rungs takes three percents, e.g. 1,3,6");
  const bps = parts.map((p, i) => percentToBps(p, `rung ${i}`)) as [number, number, number];
  if (bps[0] > bps[1] || bps[1] > bps[2]) throw new Error("--rungs must not decrease");
  return bps;
}

/** "0.01" -> 10_000_000 lamports, exactly. */
export function parseSol(text: string): bigint {
  const m = /^(\d+)(?:\.(\d{1,9}))?$/.exec(text);
  if (!m) throw new Error(`not a SOL amount with at most 9 decimals: ${text}`);
  return BigInt(m[1]) * 1_000_000_000n + BigInt((m[2] ?? "").padEnd(9, "0"));
}
