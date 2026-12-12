// Writes lib/counter-snapshot.json: every finalized transaction of the Rung program so far, as the counter keeps them
// (public data, read from the public endpoint at its pace: about one a second; what the file already has is not read
// again). Run it now and then so that a fresh server has little to read:
//   cd web && npx tsx scripts/counter-snapshot.mts
import { writeFileSync } from "node:fs";

import { countSnapshot, readAllForSnapshot } from "../lib/counter";
import { STATUS } from "../lib/status";

const s = await readAllForSnapshot(STATUS.programId);
writeFileSync(new URL("../lib/counter-snapshot.json", import.meta.url), JSON.stringify(s) + "\n");
console.log(`${s.transactions.length} transactions, read at ${new Date(s.readAt).toISOString()}`);
void countSnapshot;
