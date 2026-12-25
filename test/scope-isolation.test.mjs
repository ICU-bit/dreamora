// @ts-check
// Synthetic verification for HANDOFF.md's "推荐下一步" item 2: session/workspace/project
// attribution isolation. No real conversations, model calls, or plugin installs involved.
import assert from "node:assert/strict";
import test from "node:test";
import { MemoryError, MemoryStore, createScope } from "../packages/core/dist/index.js";
import { projectA, projectB, temporaryDatabase } from "./temp-database.mjs";

/** @typedef {import("../packages/core/dist/index.js").Scope} Scope */

/** @param {() => unknown} operation @param {import("../packages/core/dist/index.js").MemoryErrorCode} code */
function rejected(operation, code) {
  assert.throws(operation, (/** @type {unknown} */ error) => error instanceof MemoryError && error.code === code);
}

test("scope isolation: same project across a new session still finds the prior decision", (t) => {
  const { filename } = temporaryDatabase(t);
  // "会话一": 写入决定后关闭连接，模拟一次会话结束。
  const sessionOne = MemoryStore.open(filename);
  try {
    sessionOne.create(projectA, {
      memoryId: "build-tool",
      eventId: "session-one-create",
      body: "合成：本项目构建工具选定为 pnpm。",
    });
  } finally { sessionOne.close(); }

  // "会话二": 重新打开同一个数据库、同一个项目 scope，模拟新会话重新连接。
  const sessionTwo = MemoryStore.open(filename);
  try {
    const found = sessionTwo.get(projectA, "build-tool");
    assert.equal(found?.body, "合成：本项目构建工具选定为 pnpm。");
    assert.equal(sessionTwo.search(projectA, { query: "pnpm" }).length, 1);
  } finally { sessionTwo.close(); }
});

test("scope isolation: a different project in the same workspace cannot see the memory", (t) => {
  const { filename } = temporaryDatabase(t);
  const workspace = createScope("workspace", projectA.id);
  const db = MemoryStore.open(filename);
  try {
    db.create(projectA, { memoryId: "secret-a", eventId: "create-a", body: "合成：仅属于甲项目的决定。" });
    db.create(workspace, { memoryId: "secret-ws", eventId: "create-ws", body: "合成：仅属于工作区层级的笔记。" });

    // 同一个工作区下的另一个项目（乙）看不到甲项目或工作区层级的记忆。
    assert.equal(db.get(projectB, "secret-a"), undefined);
    assert.equal(db.get(projectB, "secret-ws"), undefined);
    assert.equal(db.list(projectB).length, 0);
    assert.deepEqual(db.search(projectB, { query: "仅属于" }), []);

    // 工作区 scope 本身与项目 scope 是两个独立的桶，互不包含。
    assert.equal(db.get(workspace, "secret-a"), undefined);
    assert.equal(db.get(projectA, "secret-ws"), undefined);
  } finally { db.close(); }
});

test("scope isolation: a different workspace entirely cannot see another workspace's memory", (t) => {
  const { filename } = temporaryDatabase(t);
  const workspaceOne = createScope("workspace", "synthetic-workspace-one");
  const workspaceTwo = createScope("workspace", "synthetic-workspace-two");
  const db = MemoryStore.open(filename);
  try {
    db.create(workspaceOne, { memoryId: "note", eventId: "create-one", body: "合成：工作区一的笔记。" });
    assert.equal(db.get(workspaceTwo, "note"), undefined);
    assert.equal(db.list(workspaceTwo).length, 0);
    assert.deepEqual(db.search(workspaceTwo, { query: "工作区一" }), []);
    // 全局 scope 也看不到任何工作区层级的内容：没有向上冒泡或回退。
    const global = createScope("global", "user:$local");
    assert.equal(db.get(global, "note"), undefined);
    assert.deepEqual(db.search(global, { query: "工作区一" }), []);
  } finally { db.close(); }
});

test("scope isolation: workspace delete-and-recreate does not inherit the old id's data", (t) => {
  const { filename } = temporaryDatabase(t);
  const db = MemoryStore.open(filename);
  try {
    // 模拟宿主第一次把某工作区映射为 "workspace-original-id"。
    const originalWorkspace = createScope("workspace", "workspace-original-id");
    db.create(originalWorkspace, { memoryId: "pre-delete", eventId: "create-pre", body: "合成：删除前的工作区记忆。" });
    assert.equal(db.get(originalWorkspace, "pre-delete")?.body, "合成：删除前的工作区记忆。");

    // 工作区被删除重建后，宿主分配了一个新的不透明 ID（即便指向"同一个"逻辑工作区，
    // Core 也不做路径继承或哈希推断，所以这里用不同的 id 字符串模拟重建）。
    const recreatedWorkspace = createScope("workspace", "workspace-recreated-id");
    assert.equal(db.get(recreatedWorkspace, "pre-delete"), undefined);
    assert.equal(db.list(recreatedWorkspace).length, 0);

    // 旧 id 下的数据并未被自动清除（Core 不知道"删除重建"发生过），
    // 但也不会泄漏到新 id：这正是"宿主必须自行判定映射失效并停止该范围操作"的边界。
    assert.equal(db.get(originalWorkspace, "pre-delete")?.body, "合成：删除前的工作区记忆。");
  } finally { db.close(); }
});

test("scope isolation: missing or ambiguous scope identity is rejected, never inherited or defaulted", (t) => {
  const { filename } = temporaryDatabase(t);
  const db = MemoryStore.open(filename);
  try {
    db.create(projectA, { memoryId: "control", eventId: "create-control", body: "合成：对照组记忆。" });

    // 项目映射缺失或为空：拒绝，而不是回退到某个默认/全局范围。
    for (const badId of ["", "   ", undefined, null]) {
      assert.throws(() => createScope("project", /** @type {any} */ (badId)), (/** @type {unknown} */ error) => error instanceof MemoryError && error.code === "INVALID_SCOPE");
    }

    // 直接构造的非法 scope 对象同样在每个操作入口被拒绝，不会被当作全局或被忽略。
    /** @type {Scope} */
    const ambiguous = /** @type {any} */ ({ kind: "project", id: projectA.id, extra: "unexpected" });
    rejected(() => db.get(ambiguous, "control"), "INVALID_SCOPE");
    rejected(() => db.list(ambiguous), "INVALID_SCOPE");
    rejected(() => db.search(ambiguous, { query: "对照组" }), "INVALID_SCOPE");

    // 合法 scope 仍然正常工作：拒绝非法输入不影响正常路径。
    assert.equal(db.get(projectA, "control")?.body, "合成：对照组记忆。");
  } finally { db.close(); }
});
