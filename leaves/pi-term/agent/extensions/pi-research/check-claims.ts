#!/usr/bin/env bun
// Checks the corroborated claims in a workspace the same way /research-save does:
//   bun check-claims.ts <workspace-dir>
import { corroboratedClaims, readIndex } from "./workspace.ts";
import { checkClaims, loadCaptures } from "./verify.ts";

const ws = process.argv[2];
if (!ws) {
  console.error("usage: bun check-claims.ts <workspace-dir>");
  process.exit(2);
}
const res = await readIndex(ws);
if (!res.ok) {
  console.error(res.error);
  process.exit(1);
}
const checks = checkClaims(corroboratedClaims(res.index), await loadCaptures(ws, res.index));
for (const c of checks) console.log(`${c.ok ? "ok  " : "FAIL"} ${c.claim.id}: ${c.reason}`);
console.log(`${checks.filter((c) => c.ok).length} of ${checks.length} corroborated claims check out`);
