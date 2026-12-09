// Loading the relayer key from environment variables (Node: it may read a keypair file). Used by
// server.mjs (through node.ts) and by the Next.js route.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { Keypair } from "@rung/client";

import { type RelayerSigner, keypairSigner } from "./cosign-rules.ts";
import type { EnvVars } from "./env.ts";

export interface LoadedRelayer {
  signer: RelayerSigner;
  ephemeral: boolean;
  /** Where the key came from, in words (never the key or the file's content). */
  source: string;
}

/**
 * The relayer key from the environment (names without `prefix`):
 *   RELAYER_EPHEMERAL=1     a throwaway in-memory keypair (no SOL: co-signing works, sending fails; mainnet buying is disabled)
 *   RELAYER_SECRET_KEY      the secret key as a JSON array of 64 numbers (hosts without files)
 *   RELAYER_KEYPAIR         the path of a keypair file (a JSON array of 64 numbers)
 * Throws with a message that never quotes the key or the file's content.
 */
export function relayerFromVars(vars: EnvVars, prefix = ""): LoadedRelayer {
  const v = (n: string) => vars[`${prefix}${n}`]?.trim();
  if (v("RELAYER_EPHEMERAL") === "1") return { signer: keypairSigner(Keypair.generate()), ephemeral: true, source: "ephemeral in-memory keypair" };
  const fromArray = (text: string, what: string) => {
    let kp: Keypair;
    try {
      const bytes = JSON.parse(text);
      if (!Array.isArray(bytes) || bytes.length !== 64) throw new Error("shape");
      kp = Keypair.fromSecretKey(Uint8Array.from(bytes));
    } catch {
      throw new Error(`${what} is not a JSON array of the 64 bytes of a secret key`);
    }
    return kp;
  };
  const secret = v("RELAYER_SECRET_KEY");
  if (secret) return { signer: keypairSigner(fromArray(secret, `${prefix}RELAYER_SECRET_KEY`)), ephemeral: false, source: `${prefix}RELAYER_SECRET_KEY` };
  const file = v("RELAYER_KEYPAIR");
  if (file) {
    const full = file.startsWith("~/") ? path.join(os.homedir(), file.slice(2)) : file;
    let text: string;
    try {
      // a path chosen at run time by the operator: not something a bundler should trace
      text = fs.readFileSync(/*turbopackIgnore: true*/ full, "utf8");
    } catch {
      throw new Error(`could not read the relayer keypair file (${prefix}RELAYER_KEYPAIR)`);
    }
    return { signer: keypairSigner(fromArray(text, `the file in ${prefix}RELAYER_KEYPAIR`)), ephemeral: false, source: "keypair file" };
  }
  throw new Error(`set ${prefix}RELAYER_KEYPAIR (a keypair file), ${prefix}RELAYER_SECRET_KEY (a JSON array) or ${prefix}RELAYER_EPHEMERAL=1`);
}
