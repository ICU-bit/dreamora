// @ts-check
import assert from "node:assert/strict";
import test from "node:test";
import { MemoryStore } from "../packages/core/dist/index.js";
import { projectA, projectB, temporaryDatabase } from "./temp-database.mjs";

test("segmented query requires all terms in one scope, ranks phrases first and leaves literal search intact", (t) => {
  const { filename } = temporaryDatabase(t);
  const db = MemoryStore.open(filename);
  try {
    for (const [i, body] of ["中文说明，支持搜索 SQLite", "中文说明", "搜索 SQLite", "合成：中文搜索 SQLite，保持原文。"].entries()) {
      db.create(projectA, { memoryId: `a${i}`, eventId: `create${i}`, body });
    }
    db.create(projectB, { memoryId: "b", eventId: "create-b", body: "中文搜索 SQLite" });
    const query = "中文搜索 SQLite";
    assert.deepEqual(db.search(projectA, { query }).map(row => row.memoryId), ["a3"]);
    assert.deepEqual(db.searchWords(projectA, { query }).map(row => row.memoryId), ["a3", "a0"]);
    assert.equal(db.searchWords(projectA, { query, limit: 1 })[0]?.memoryId, "a3");
    assert.equal(db.searchWords(projectA, { query: "搜索 中文 中文" }).length, 2);
    assert.deepEqual(db.searchWords(projectA, { query: "中文 sqlite" }), []);
    assert.deepEqual(db.searchWords(projectA, { query: " ； — 。 " }), []);
    assert.deepEqual(db.searchWords(projectA, { query: "SQLite OR NOT" }), []);
    assert.throws(() => db.searchWords(projectA, { query: Array.from({ length: 17 }, (_, i) => `word${i}`).join(" ") }), { code: "INVALID_INPUT" });
    db.correct(projectA, "a0", { revision: 1, eventId: "correct", body: "合成：改为别的存储。" });
    db.remove(projectA, "a3", { revision: 1, eventId: "remove" });
    assert.deepEqual(db.searchWords(projectA, { query }), []);
    assert.equal(db.searchWords(projectB, { query })[0]?.memoryId, "b");
  } finally { db.close(); }
});

test("literal trigram and short fallback match the same code-point substring contract", (t) => {
  const { filename } = temporaryDatabase(t);
  const db = MemoryStore.open(filename);
  try {
    const body = '😀甲中A🧠\n旧"版本* C++ OR 100%_𠮷';
    const chars = [...body];
    db.create(projectA, { memoryId: "unicode", eventId: "unicode", body });
    for (let start = 0; start < chars.length; start++) {
      for (const n of [1, 2, 3, 5]) {
        const query = chars.slice(start, start + n).join("");
        assert.equal(db.search(projectA, { query }).length, query.trim() ? 1 : 0, JSON.stringify(query));
      }
    }
    for (const query of ['" OR "', "a🧠", "a🧠\n", "𠮷甲", "旧版本", "旧*", "  "]) {
      assert.deepEqual(db.search(projectA, { query }), []);
    }
  } finally { db.close(); }
});
