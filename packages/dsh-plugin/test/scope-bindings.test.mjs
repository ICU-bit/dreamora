// @ts-check
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, existsSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemoryStore } from "@dreamora/core";
import { ProjectBindings, ScopeResolver, isWithinDirectory } from "../dist/index.js";

/** @param {import("node:test").TestContext} t */
function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), "dreamora-scope-"));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  return dir;
}

function createWorkspaceMap() {
  /** @type {Map<string, { id: string, defaultEnvironmentId: string }>} */
  const bySession = new Map();
  /** @type {Map<string, string>} */
  const envDirs = new Map();
  return {
    bySession,
    envDirs,
    registry: {
      resolveBySession: (/** @type {string} */ sid) => bySession.get(sid),
      mainDirectory: (/** @type {string} */ envId) => {
        const d = envDirs.get(envId);
        if (d === undefined) throw new Error("env missing");
        return d;
      },
    },
  };
}

test("workspace scope: bound to WorkspaceRegistry session ownership only; never falls back to cwd/path", (t) => {
  const root = tempDir(t);
  const dirA = join(root, "alpha");
  mkdirSync(dirA);
  const wm = createWorkspaceMap();
  wm.envDirs.set("env-a", dirA);
  wm.bySession.set("s1", { id: "ws-uuid-1", defaultEnvironmentId: "env-a" });
  const bindings = new ProjectBindings(join(root, "bindings.json"));
  const resolver = new ScopeResolver({ workspaces: wm.registry, bindings, enableProjectScope: true });

  const r = resolver.resolveScope("s1", undefined, { kind: "workspace" }, { createProject: false });
  assert.equal(r.ok, true);
  if (r.ok) {
    assert.equal(r.scope.kind, "workspace");
    assert.equal(r.scope.id, "ws-uuid-1");
  }

  // Ungrouped session fails closed on ALL scopes (including global).
  for (const kind of /** @type {const} */ (["workspace", "project", "global"])) {
    const res = resolver.resolveScope("unknown-session", undefined, { kind, repoDir: dirA }, { createProject: false });
    assert.equal(res.ok, false);
    if (!res.ok) assert.equal(res.code, "SCOPE_UNAVAILABLE");
  }

  // Non-main session origins denied on all scopes.
  for (const origin of ["subagent", "side", "rewind"]) {
    const res = resolver.resolveScope("s1", origin, { kind: "workspace" }, { createProject: false });
    assert.equal(res.ok, false);
    if (!res.ok) assert.equal(res.code, "NOT_MAIN_SESSION");
  }

  // Explicit global only.
  const g = resolver.resolveScope("s1", undefined, { kind: "global" }, { createProject: false });
  assert.equal(g.ok, true);
  if (g.ok) assert.deepEqual(g.scope, { kind: "global", id: "user:$local" });

  // Workspace deletion -> immediately unavailable (no cached workspaceId reuse).
  wm.bySession.delete("s1");
  const afterDelete = resolver.resolveScope("s1", undefined, { kind: "workspace" }, { createProject: false });
  assert.equal(afterDelete.ok, false);

  // Re-created workspace over same directory has a new WorkspaceId -> fresh scope, no inheritance of old memories.
  wm.envDirs.set("env-a2", dirA);
  wm.bySession.set("s-new", { id: "ws-uuid-2", defaultEnvironmentId: "env-a2" });
  const recreated = resolver.resolveScope("s-new", undefined, { kind: "workspace" }, { createProject: false });
  assert.equal(recreated.ok, true);
  if (recreated.ok && r.ok) {
    assert.equal(recreated.scope.id, "ws-uuid-2");
    assert.notEqual(recreated.scope.id, r.scope.id);
  }
});

test("project scope: opaque UUID binding, containment check, workspace isolation, Core store enforcement", (t) => {
  const root = tempDir(t);
  const wsDir = join(root, "ws-one");
  const repoA = join(wsDir, "repo-a");
  const repoB = join(wsDir, "repo-b");
  const outsideDir = join(root, "outside-repo");
  mkdirSync(repoA, { recursive: true });
  mkdirSync(repoB, { recursive: true });
  mkdirSync(outsideDir, { recursive: true });

  const wm = createWorkspaceMap();
  wm.envDirs.set("env-1", wsDir);
  wm.bySession.set("s-w1", { id: "ws-1", defaultEnvironmentId: "env-1" });
  wm.bySession.set("s-w2", { id: "ws-2", defaultEnvironmentId: "env-2" });
  wm.envDirs.set("env-2", wsDir); // Deliberately share directory mapping to prove workspaceId still separates bindings

  const mapFile = join(root, "bindings.json");
  const bindings = new ProjectBindings(mapFile);
  const resolver = new ScopeResolver({ workspaces: wm.registry, bindings, enableProjectScope: true });

  // Invalid / outside / relative repoDir rejected
  assert.equal(resolver.resolveScope("s-w1", undefined, { kind: "project" }, { createProject: true }).ok, false);
  assert.equal(resolver.resolveScope("s-w1", undefined, { kind: "project", repoDir: "repo-a" }, { createProject: true }).ok, false);
  assert.equal(resolver.resolveScope("s-w1", undefined, { kind: "project", repoDir: outsideDir }, { createProject: true }).ok, false);
  assert.equal(resolver.resolveScope("s-w1", undefined, { kind: "project", repoDir: join(wsDir, "no-such") }, { createProject: true }).ok, false);

  // Read without prior binding does NOT create a binding
  const unbound = resolver.resolveScope("s-w1", undefined, { kind: "project", repoDir: repoA }, { createProject: false });
  assert.equal(unbound.ok, false);
  assert.equal(existsSync(mapFile), false);

  // Save in project scope creates opaque UUID, never derived from path text
  const pA1 = resolver.resolveScope("s-w1", undefined, { kind: "project", repoDir: repoA }, { createProject: true });
  assert.equal(pA1.ok, true);
  if (!pA1.ok) return;
  assert.equal(pA1.scope.kind, "project");
  assert.match(pA1.scope.id, /^[0-9a-f-]{36}$/u);
  assert.equal(pA1.scope.id.includes("repo-a"), false);

  // Persistence across ProjectBindings instances (reload from disk)
  const reloadedBindings = new ProjectBindings(mapFile);
  const reloadedResolver = new ScopeResolver({ workspaces: wm.registry, bindings: reloadedBindings, enableProjectScope: true });
  const pA1Reloaded = reloadedResolver.resolveScope("s-w1", undefined, { kind: "project", repoDir: repoA }, { createProject: false });
  assert.equal(pA1Reloaded.ok, true);
  if (pA1Reloaded.ok) assert.equal(pA1Reloaded.scope.id, pA1.scope.id);

  // Different project directory in same workspace -> different project scope
  const pB1 = resolver.resolveScope("s-w1", undefined, { kind: "project", repoDir: repoB }, { createProject: true });
  assert.equal(pB1.ok, true);
  if (!pB1.ok) return;
  assert.notEqual(pB1.scope.id, pA1.scope.id);

  // Same repoDir resolved from another workspace -> different project UUID (workspace-scoped bindings)
  const pA2 = resolver.resolveScope("s-w2", undefined, { kind: "project", repoDir: repoA }, { createProject: true });
  assert.equal(pA2.ok, true);
  if (!pA2.ok) return;
  assert.notEqual(pA2.scope.id, pA1.scope.id);

  // Verify Core store enforces the separation end to end
  const db = MemoryStore.open(join(root, "scope.sqlite"));
  try {
    db.create(pA1.scope, { memoryId: "m-a1", eventId: "ev-a1", body: "甲项目构建工具是 pnpm" });
    assert.equal(db.get(pB1.scope, "m-a1"), undefined);
    assert.equal(db.get(pA2.scope, "m-a1"), undefined);
    assert.equal(db.search(pA2.scope, { query: "pnpm" }).length, 0);
    assert.equal(db.get(pA1Reloaded.scope, "m-a1")?.body, "甲项目构建工具是 pnpm");
  } finally {
    db.close();
  }

  // Corrupt bindings file -> project fails closed, workspace/global still work
  writeFileSync(mapFile, "{ not json", "utf8");
  const corruptBindings = new ProjectBindings(mapFile);
  const corruptResolver = new ScopeResolver({ workspaces: wm.registry, bindings: corruptBindings, enableProjectScope: true });
  const projAfterCorrupt = corruptResolver.resolveScope("s-w1", undefined, { kind: "project", repoDir: repoA }, { createProject: true });
  assert.equal(projAfterCorrupt.ok, false);
  if (!projAfterCorrupt.ok) assert.equal(projAfterCorrupt.code, "PROJECT_BINDINGS_UNAVAILABLE");
  assert.equal(corruptResolver.resolveScope("s-w1", undefined, { kind: "workspace" }, { createProject: false }).ok, true);

  // isWithinDirectory boundary sanity (sibling prefix directory ws-one-2 must not match ws-one)
  assert.equal(isWithinDirectory(wsDir, repoA), true);
  assert.equal(isWithinDirectory(wsDir, wsDir + "-2"), false);
  assert.equal(isWithinDirectory(wsDir, realpathSync(wsDir)), true);
});
