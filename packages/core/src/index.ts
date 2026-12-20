import { closeSync, fstatSync, lstatSync, openSync, realpathSync, statSync, unlinkSync } from "node:fs";
import { dirname, extname, isAbsolute, relative, resolve, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";

export type Scope =
  | { readonly kind: "global"; readonly id: "user:$local" }
  | { readonly kind: "workspace" | "project"; readonly id: string };

export interface ScopedMemory {
  readonly scope: Scope;
  readonly memoryId: string;
  readonly eventId: string;
  readonly revision: number;
  readonly body: string;
  readonly tags: readonly string[];
}

export interface CreateMemoryInput {
  readonly memoryId: string;
  readonly eventId: string;
  readonly body: string;
  readonly tags?: readonly string[];
}

export interface RemoveMemoryInput {
  readonly eventId: string;
  /** The revision observed by the caller, not the next revision. */
  readonly revision: number;
}

export interface UpdateMemoryInput extends RemoveMemoryInput {
  readonly body?: string;
  readonly tags?: readonly string[];
}

export interface SearchMemoryInput {
  readonly query: string;
  readonly limit?: number;
}

export interface MemoryReceipt {
  readonly outcome: "written" | "deleted" | "replayed";
  readonly revision: number;
}

export type MemoryErrorCode = "CLOSED" | "INVALID_SCOPE" | "INVALID_INPUT" | "DATABASE_LOCATION"
  | "DATABASE_FORMAT" | "NOT_FOUND" | "REVISION_CONFLICT" | "EVENT_CONFLICT" | "MEMORY_DELETED";

export class MemoryError extends Error {
  override readonly name = "MemoryError";
  constructor(readonly code: MemoryErrorCode) { super(code); }
}

const applicationId = 1212369220;
const schemaVersion = 1;
// Use the same DDL to create and identify this private format. No test writes or migrations on open.
const schema = [
  `CREATE TABLE memories (
    memory_id TEXT PRIMARY KEY,
    scope_kind TEXT NOT NULL CHECK (scope_kind IN ('global', 'workspace', 'project')),
    scope_id TEXT NOT NULL CHECK (length(scope_id) > 0),
    revision INTEGER NOT NULL CHECK (revision > 0),
    body TEXT, tags_json TEXT,
    is_deleted INTEGER NOT NULL DEFAULT 0 CHECK (is_deleted IN (0, 1)),
    CHECK ((is_deleted = 1 AND body IS NULL AND tags_json IS NULL) OR
           (is_deleted = 0 AND body IS NOT NULL AND tags_json IS NOT NULL)),
    CHECK (scope_kind != 'global' OR scope_id = 'user:$local')
  ) STRICT`,
  `CREATE TABLE memory_events (
    event_id TEXT PRIMARY KEY,
    memory_id TEXT NOT NULL REFERENCES memories(memory_id),
    action TEXT NOT NULL CHECK (action IN ('create', 'update', 'delete')),
    revision INTEGER NOT NULL CHECK (revision > 0),
    UNIQUE (memory_id, revision)
  ) STRICT`,
  `CREATE INDEX memories_by_scope ON memories(scope_kind, scope_id, is_deleted, memory_id)`,
];

function validateLibrary(db: DatabaseSync): void {
  if (db.prepare("PRAGMA application_id").get()?.application_id !== applicationId
    || db.prepare("PRAGMA user_version").get()?.user_version !== schemaVersion) throw new MemoryError("DATABASE_FORMAT");
  const objects = db.prepare("SELECT sql FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*'").all();
  if (objects.length !== schema.length || !schema.every(sql => objects.some(row => row.sql === sql))) {
    throw new MemoryError("DATABASE_FORMAT");
  }
}

function inside(root: string, target: string): boolean {
  const path = relative(root, target);
  return !isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`);
}

// Require an existing, trusted data directory. Only an exclusively created file may be initialized.
interface FileReservation { readonly fresh: boolean; readonly handle?: number; }

function reserveFile(filename: string): FileReservation {
  try {
    if (typeof filename !== "string" || !isAbsolute(filename) || filename.includes("\0") || !filename.isWellFormed()
      || /^[\\/]{2}/u.test(filename) || extname(filename) !== ".sqlite" || resolve(filename) !== filename
      || inside(resolve(import.meta.dirname, "../../.."), filename) || inside(process.cwd(), filename)
      || relative(realpathSync.native(dirname(filename)), dirname(filename)) !== "") throw new MemoryError("DATABASE_LOCATION");
    if (process.platform !== "win32" && (statSync(dirname(filename)).mode & 0o077) !== 0) throw new MemoryError("DATABASE_LOCATION");
    const file = lstatSync(filename, { throwIfNoEntry: false });
    if (file) {
      if (!file.isFile() || file.nlink !== 1) throw new MemoryError("DATABASE_LOCATION");
      if (process.platform !== "win32" && (file.mode & 0o077) !== 0) throw new MemoryError("DATABASE_LOCATION");
      return { fresh: false };
    }
    return { fresh: true, handle: openSync(filename, "wx", 0o600) };
  } catch {
    throw new MemoryError("DATABASE_LOCATION");
  }
}

function removeOwnedReservation(reservation: FileReservation, filename: string): void {
  if (!reservation.fresh || reservation.handle === undefined) return;
  try {
    const created = fstatSync(reservation.handle, { bigint: true });
    const current = lstatSync(filename, { bigint: true });
    if (current.isFile() && created.size === 0n && current.size === 0n && created.dev === current.dev && created.ino === current.ino
      && created.nlink === 1n && current.nlink === 1n) unlinkSync(filename);
  } catch { /* If identity cannot be proved, leave the path untouched. */ }
}

function transaction<T>(db: DatabaseSync, work: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = work();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw error;
  }
}

function validId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 512 && value.isWellFormed()
    && value.trim() === value && value.normalize("NFC") === value && !/[\u0000-\u001f\u007f\u2028\u2029]/u.test(value);
}

function validateScope(scope: Scope): void {
  if (!scope || typeof scope !== "object" || !Object.hasOwn(scope, "kind") || !Object.hasOwn(scope, "id")
    || Object.keys(scope).length !== 2 || !(scope.kind === "global" ? scope.id === "user:$local"
      : (scope.kind === "workspace" || scope.kind === "project") && validId(scope.id))) throw new MemoryError("INVALID_SCOPE");
}

function validBody(value: unknown): value is string {
  return typeof value === "string" && value.length <= 2000 && value.trim().length > 0 && value.isWellFormed() && !value.includes("\0");
}

function validTags(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= 32 && [...value].every(tag => validId(tag) && tag.length <= 64);
}

function parseRow(row: Record<string, unknown>): ScopedMemory {
  if (typeof row.tags_json !== "string" || !validBody(row.body) || !validId(row.memory_id) || !validId(row.event_id)
    || typeof row.revision !== "number" || !Number.isSafeInteger(row.revision)) throw new MemoryError("DATABASE_FORMAT");
  const tags: unknown = JSON.parse(row.tags_json);
  if (!validTags(tags)) throw new MemoryError("DATABASE_FORMAT");
  const scope = { kind: row.scope_kind, id: row.scope_id } as Scope;
  validateScope(scope);
  return { scope, memoryId: row.memory_id, eventId: row.event_id, revision: row.revision, body: row.body, tags };
}

const visible = `SELECT m.*, e.event_id FROM memories m
  JOIN memory_events e ON e.memory_id = m.memory_id AND e.revision = m.revision
  WHERE m.scope_kind = ? AND m.scope_id = ? AND m.is_deleted = 0`;

type Action = "create" | "update" | "delete";

/** Synchronous local store. The caller supplies an authorized, stable scope on every operation. */
export class MemoryStore {
  readonly #db: DatabaseSync;
  private constructor(db: DatabaseSync) { this.#db = db; }

  static open(filename: string): MemoryStore {
    const reservation = reserveFile(filename);
    const fresh = reservation.fresh;
    let db: DatabaseSync | undefined;
    try {
      if (!fresh) {
        const readonly = new DatabaseSync(filename, { readOnly: true, timeout: 5000, enableForeignKeyConstraints: true });
        try { validateLibrary(readonly); }
        finally { readonly.close(); }
      }
      const connection = new DatabaseSync(filename, { timeout: 5000, enableForeignKeyConstraints: true });
      db = connection;
      connection.exec("PRAGMA trusted_schema = OFF");
      if (fresh) {
        transaction(connection, () => {
          if (connection.prepare("SELECT 1 FROM sqlite_schema LIMIT 1").get()) throw new MemoryError("DATABASE_FORMAT");
          for (const sql of schema) connection.exec(sql);
          connection.exec(`PRAGMA application_id = ${applicationId}; PRAGMA user_version = ${schemaVersion}`);
        });
      } else validateLibrary(connection);
      return new MemoryStore(connection);
    } catch {
      db?.close();
      removeOwnedReservation(reservation, filename);
      throw new MemoryError("DATABASE_FORMAT");
    } finally {
      if (reservation.handle !== undefined) closeSync(reservation.handle);
    }
  }

  close(): void { if (this.#db.isOpen) this.#db.close(); }

  #check(scope: Scope): void {
    if (!this.#db.isOpen) throw new MemoryError("CLOSED");
    validateScope(scope);
  }

  get(scope: Scope, memoryId: string): ScopedMemory | undefined {
    this.#check(scope);
    if (!validId(memoryId)) throw new MemoryError("INVALID_INPUT");
    const row = this.#db.prepare(`${visible} AND m.memory_id = ?`).get(scope.kind, scope.id, memoryId);
    return row && parseRow(row);
  }

  list(scope: Scope): ScopedMemory[] {
    this.#check(scope);
    return this.#db.prepare(`${visible} ORDER BY m.memory_id`).all(scope.kind, scope.id).map(parseRow);
  }

  /** Literal, case-sensitive substring of current body only. No JSON escaping or FTS syntax. */
  search(scope: Scope, input: SearchMemoryInput): ScopedMemory[] {
    this.#check(scope);
    if (!input || typeof input.query !== "string" || input.query.length > 1000 || !input.query.isWellFormed()
      || input.query.includes("\0")) throw new MemoryError("INVALID_INPUT");
    const { query, limit = 20 } = input;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new MemoryError("INVALID_INPUT");
    if (!query.trim()) return [];
    return this.#db.prepare(`${visible} AND instr(m.body, ?) > 0 ORDER BY m.memory_id LIMIT ?`)
      .all(scope.kind, scope.id, query, limit).map(parseRow);
  }

  create(scope: Scope, input: CreateMemoryInput): MemoryReceipt {
    this.#check(scope);
    if (!input || !validBody(input.body) || (input.tags !== undefined && !validTags(input.tags))) throw new MemoryError("INVALID_INPUT");
    return this.#write(scope, input.memoryId, input.eventId, "create", 0, input.body, input.tags ?? []);
  }

  update(scope: Scope, memoryId: string, input: UpdateMemoryInput): MemoryReceipt {
    this.#check(scope);
    if (!input || (input.body === undefined && input.tags === undefined) || (input.body !== undefined && !validBody(input.body))
      || (input.tags !== undefined && !validTags(input.tags))) throw new MemoryError("INVALID_INPUT");
    return this.#write(scope, memoryId, input.eventId, "update", input.revision, input.body, input.tags);
  }

  remove(scope: Scope, memoryId: string, input: RemoveMemoryInput): MemoryReceipt {
    this.#check(scope);
    if (!input) throw new MemoryError("INVALID_INPUT");
    return this.#write(scope, memoryId, input.eventId, "delete", input.revision);
  }

  #write(scope: Scope, id: string, event: string, action: Action, base: number, body?: string, tags?: readonly string[]): MemoryReceipt {
    if (!validId(id) || !validId(event) || !Number.isSafeInteger(base) || base >= Number.MAX_SAFE_INTEGER
      || (action !== "create" && base < 1)) throw new MemoryError("INVALID_INPUT");
    const revision = base + 1;
    return transaction(this.#db, () => {
      const seen = this.#db.prepare(`SELECT e.memory_id, e.action, e.revision, m.scope_kind, m.scope_id
        FROM memory_events e JOIN memories m ON e.memory_id = m.memory_id WHERE e.event_id = ?`).get(event);
      if (seen) {
        if (seen.scope_kind !== scope.kind || seen.scope_id !== scope.id || seen.memory_id !== id
          || seen.action !== action || seen.revision !== revision) throw new MemoryError("EVENT_CONFLICT");
        // An acknowledgment identifies the original operation; it never returns or reapplies a payload.
        return { outcome: "replayed", revision };
      }
      if (action === "create") {
        const inserted = this.#db.prepare(`INSERT INTO memories (memory_id, scope_kind, scope_id, revision, body, tags_json)
          VALUES (?, ?, ?, 1, ?, ?) ON CONFLICT(memory_id) DO NOTHING`).run(id, scope.kind, scope.id, body!, JSON.stringify(tags));
        if (inserted.changes !== 1) throw new MemoryError("EVENT_CONFLICT");
      } else {
        const current = this.#db.prepare(`SELECT revision, is_deleted FROM memories
          WHERE scope_kind = ? AND scope_id = ? AND memory_id = ?`).get(scope.kind, scope.id, id);
        if (!current) throw new MemoryError("NOT_FOUND");
        if (current.is_deleted) throw new MemoryError("MEMORY_DELETED");
        if (current.revision !== base) throw new MemoryError("REVISION_CONFLICT");
        const deleting = action === "delete";
        const fields = deleting ? "body = NULL, tags_json = NULL, is_deleted = 1"
          : "body = coalesce(?, body), tags_json = coalesce(?, tags_json)";
        const values = deleting ? [] : [body ?? null, tags === undefined ? null : JSON.stringify(tags)];
        const result = this.#db.prepare(`UPDATE memories SET ${fields}, revision = ?
          WHERE scope_kind = ? AND scope_id = ? AND memory_id = ? AND revision = ? AND is_deleted = 0`)
          .run(...values, revision, scope.kind, scope.id, id, base);
        if (result.changes !== 1) throw new MemoryError("REVISION_CONFLICT");
      }
      this.#db.prepare("INSERT INTO memory_events (event_id, memory_id, action, revision) VALUES (?, ?, ?, ?)")
        .run(event, id, action, revision);
      return { outcome: action === "delete" ? "deleted" : "written", revision };
    });
  }
}
