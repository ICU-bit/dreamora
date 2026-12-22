// Isolate crash injection in a child process, not a production migration hook.
import { DatabaseSync } from "node:sqlite";
import { MemoryError, MemoryStore } from "../packages/core/dist/index.js";
const filename = process.argv[2];
if (!filename) process.exit(2);
let injected = false;
const exec = DatabaseSync.prototype.exec;
DatabaseSync.prototype.exec = function (sql) {
  if (sql === "BEGIN IMMEDIATE") exec.call(this, "PRAGMA cache_size=1; PRAGMA cache_spill=ON");
  exec.call(this, sql);
  if (this.isTransaction && sql.startsWith("PRAGMA user_version = 4")) {
    if (process.argv[3] !== "throw") process.exit(73);
    injected = true;
    throw new Error("synthetic migration interruption");
  }
};
try { MemoryStore.open(filename).close(); }
catch (error) {
  if (!injected || !(error instanceof MemoryError) || error.code !== "DATABASE_FORMAT") throw error;
  process.exitCode = 74;
}
