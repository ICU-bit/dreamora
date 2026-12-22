import { DatabaseSync } from "node:sqlite";

const filename = process.argv[2];
if (typeof filename !== "string") process.exit(2);
const db = new DatabaseSync(filename);
db.exec("BEGIN IMMEDIATE; UPDATE memories SET body = '合成：中断未提交。' WHERE memory_id = 'crash-target';");
// Deliberately terminate without COMMIT or close; SQLite must recover the hot journal.
process.exit(0);
