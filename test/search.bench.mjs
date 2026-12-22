// @ts-check
// Manual synthetic benchmark. No production data, no pass/fail latency threshold.
import assert from "node:assert/strict";
import { statSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { MemoryStore } from "../packages/core/dist/index.js";
import { projectA, projectB, temporaryDatabase } from "./temp-database.mjs";

test("scoped warm queries over 10,000 synthetic memories", (t) => {
  const { filename } = temporaryDatabase(t);
  const store = MemoryStore.open(filename);
  try {
    for (const scope of [projectA, projectB]) {
      const records = Array.from({ length: 5000 }, (_, i) => ({
        memoryId: `${scope.id}-${i}`, eventId: `${scope.id}-create-${i}`, revision: 1,
        action: "create", createdAt: 1, writerKind: "automatic", tags: [], sources: [],
        body: `合成记录 ${i}：${i % 500 === 499 ? "验证 SQLite 数据迁移，保留快照。" : "项目采用默认构建工具，先复核再交付。"}`,
      }));
      const json = JSON.stringify({ format: "dreamora-memory", version: 1, sourceScope: scope, records });
      assert.equal(store.importJson(scope, json).inserted, records.length);
    }
    const raw = new DatabaseSync(filename, { readOnly: true });
    try {
      const fts = raw.prepare("SELECT sum(pgsize) AS bytes FROM dbstat WHERE name GLOB 'memory_search_*'").get();
      t.diagnostic(`Node ${process.version} ${process.platform}, file=${statSync(filename).size} B, FTS5 tables=${fts?.bytes} B`);
    } finally { raw.close(); }
    for (const method of /** @type {const} */ (["search", "searchWords"])) {
      for (const query of (method === "search" ? ["数据迁移", "快照"] : ["快照 SQLite"])) {
        const times = [];
        for (let i = 0; i < 105; i++) {
          const start = performance.now();
          const hits = store[method](projectA, { query, limit: 20 });
          const ms = performance.now() - start;
          assert.equal(hits.length, 10);
          assert.ok(hits.every(hit => hit.scope.id === projectA.id));
          if (i >= 5) times.push(ms);
        }
        times.sort((a, b) => a - b);
        t.diagnostic(`${method} ${query}: 100 runs, p50=${times[49]?.toFixed(2)} ms, p95=${times[94]?.toFixed(2)} ms`);
      }
    }
  } finally { store.close(); }
});
