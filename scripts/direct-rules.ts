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

// "1.5" -> 150 bps, "1,3,6" -> [100, 300, 600], "0.01" -> 10_000_000 lamports: shared with the website's
// browser client, so they live in the client library now.
export { parseRungs, parseSol, percentToBps } from "../client/src/web/parse";
