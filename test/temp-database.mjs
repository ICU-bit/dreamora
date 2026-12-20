// @ts-check
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** @type {import("../packages/core/dist/index.js").Scope} */
export const projectA = { kind: "project", id: "synthetic-项目甲" };
/** @type {import("../packages/core/dist/index.js").Scope} */
export const projectB = { kind: "project", id: "synthetic-项目乙" };

/** Parent-owned synthetic DB, outside the repository, deleted after the parent's tests. */
/** @param {{after(callback: () => unknown): void}} t */
export function temporaryDatabase(t) {
  const dir = mkdtempSync(join(tmpdir(), "dreamora-synthetic-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return { dir, filename: join(dir, "synthetic-memory.sqlite") };
}
