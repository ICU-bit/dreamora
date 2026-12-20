// A separate process only reopens the synthetic database. The parent owns cleanup.
import assert from "node:assert/strict";
import { MemoryStore } from "../packages/core/dist/index.js";
import { projectA, projectB } from "./temp-database.mjs";

const filename = process.argv[2];
assert(filename);
const db = MemoryStore.open(filename);
try {
  assert.equal(db.get(projectA, "decision-a")?.body, "合成：甲项目使用 pnpm。");
  assert.equal(db.search(projectA, { query: "使用 pnpm" })[0]?.revision, 1);
  assert.equal(db.get(projectB, "decision-a"), undefined);
  assert.deepEqual(db.search(projectB, { query: "pnpm" }), []);
  assert.throws(() => db.remove(projectB, "decision-a", { eventId: "foreign-delete", revision: 1 }), { code: "NOT_FOUND" });
  assert.deepEqual(db.update(projectA, "decision-a", { eventId: "correct-a", revision: 1, body: "合成：本项目使用 npm。" }),
    { outcome: "written", revision: 2 });
  assert.deepEqual(db.search(projectA, { query: "pnpm" }), []);
} finally { db.close(); }
