import { randomUUID } from "node:crypto";
import { closeSync, fstatSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readSync, realpathSync, statSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { applyImport, exportJson, exportMarkdown, parseExportBundle, previewImport, type ImportPreview, type ImportResult } from "./exchange.js";
import { maxSources, MemoryError, validBody, validId, validSources, validTags, validateScope } from "./validation.js";

export { MemoryError, type MemoryErrorCode } from "./validation.js";
export type { MemoryExportRecord, MemoryExportBundle, ImportConflict, ImportPreview, ImportResult } from "./exchange.js";

export type Scope =
  | { readonly kind: "global"; readonly id: "user:$local" }
  | { readonly kind: "workspace" | "project"; readonly id: string };

export type ScopeKind = Scope["kind"];

/**
 * Construct a scope after applying the same validation used by every store
 * operation. Host adapters must provide an opaque, stable id; this core does
 * not derive ids from session objects or project paths.
 */
export function createScope(kind: ScopeKind, id: string): Scope {
  const scope = { kind, id } as Scope;
  validateScope(scope);
  return Object.freeze(scope);
}

export interface OpenDefaultOptions {
  /** Override the platform data root, primarily for tests and host policy. */
  readonly dataDirectory?: string;
}

export type SourceKind = "message" | "import" | "manual";

/** An opaque reference to an external source; Core never stores chat content. */
export interface MemorySource {
  readonly kind: SourceKind;
  readonly id: string;
}

export interface ScopedMemory {
  readonly scope: Scope;
  readonly memoryId: string;
  readonly eventId: string;
  readonly revision: number;
  readonly body: string;
  readonly tags: readonly string[];
  readonly sources: readonly MemorySource[];
}

export interface CreateMemoryInput {
  readonly memoryId: string;
  readonly eventId: string;
  readonly body: string;
  readonly tags?: readonly string[];
  readonly sources?: readonly MemorySource[];
}

export interface RemoveMemoryInput {
  readonly eventId: string;
  /** The revision observed by the caller, not the next revision. */
  readonly revision: number;
}

export interface SourceChanges {
  /** Add opaque, authorized source locators while preserving existing links. */
  readonly addSources?: readonly MemorySource[];
  /** Remove exact (kind, id) links; source content is never stored in Core. */
  readonly removeSources?: readonly MemorySource[];
}

export interface UpdateMemoryInput extends RemoveMemoryInput, SourceChanges {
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

const applicationId = 1212369220;
const schemaVersion = 4;
// Keep every supported DDL snapshot so upgrades can validate before changing anything.
const schemaV1 = [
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
] as const;

const schemaV2 = [
  schemaV1[0],
  `CREATE TABLE memory_events (
    event_id TEXT PRIMARY KEY,
    memory_id TEXT NOT NULL REFERENCES memories(memory_id),
    action TEXT NOT NULL CHECK (action IN ('create', 'update', 'delete')),
    revision INTEGER NOT NULL CHECK (revision > 0),
    created_at INTEGER NOT NULL DEFAULT 0 CHECK (created_at >= 0),
    UNIQUE (memory_id, revision)
  ) STRICT`,
  schemaV1[2],
] as const;

const schemaV3 = [
  schemaV2[0],
  `CREATE TABLE memory_events (
    event_id TEXT PRIMARY KEY,
    memory_id TEXT NOT NULL REFERENCES memories(memory_id),
    action TEXT NOT NULL CHECK (action IN ('create', 'update', 'delete')),
    revision INTEGER NOT NULL CHECK (revision > 0),
    created_at INTEGER NOT NULL DEFAULT 0 CHECK (created_at >= 0),
    writer_kind TEXT NOT NULL CHECK (writer_kind IN ('automatic', 'manual', 'legacy')),
    UNIQUE (memory_id, revision)
  ) STRICT`,
  schemaV2[2],
  `CREATE TABLE memory_evidence (
    memory_id TEXT NOT NULL REFERENCES memories(memory_id),
    source_kind TEXT NOT NULL CHECK (source_kind IN ('message', 'import', 'manual')),
    source_id TEXT NOT NULL CHECK (length(source_id) > 0),
    PRIMARY KEY (memory_id, source_kind, source_id)
  ) STRICT`,
  `CREATE INDEX evidence_by_memory ON memory_evidence(memory_id)`,
] as const;

const createSearch = `CREATE VIRTUAL TABLE memory_search USING fts5(memory_id UNINDEXED, body, tokenize='trigram case_sensitive 1')`;
const schemaV4 = [
  ...schemaV3,
  createSearch,
  `CREATE TABLE 'memory_search_config'(k PRIMARY KEY, v) WITHOUT ROWID`,
  `CREATE TABLE 'memory_search_content'(id INTEGER PRIMARY KEY, c0, c1)`,
  `CREATE TABLE 'memory_search_data'(id INTEGER PRIMARY KEY, block BLOB)`,
  `CREATE TABLE 'memory_search_docsize'(id INTEGER PRIMARY KEY, sz BLOB)`,
  `CREATE TABLE 'memory_search_idx'(segid, term, pgno, PRIMARY KEY(segid, term)) WITHOUT ROWID`,
];

function schemaFor(version: number): readonly string[] | undefined {
  return version === 1 ? schemaV1 : version === 2 ? schemaV2 : version === 3 ? schemaV3 : version === 4 ? schemaV4 : undefined;
}

function validateLibrary(db: DatabaseSync, expectedVersion = schemaVersion): void {
  const expectedSchema = schemaFor(expectedVersion);
  if (!expectedSchema || db.prepare("PRAGMA application_id").get()?.application_id !== applicationId
    || db.prepare("PRAGMA user_version").get()?.user_version !== expectedVersion) throw new MemoryError("DATABASE_FORMAT");
  const objects = db.prepare("SELECT sql FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*'").all();
  if (objects.length !== expectedSchema.length || !expectedSchema.every(sql => objects.some(row => row.sql === sql))) {
    throw new MemoryError("DATABASE_FORMAT");
  }
}

function validateSupportedLibrary(db: DatabaseSync): number {
  const version = db.prepare("PRAGMA user_version").get()?.user_version;
  if (typeof version !== "number") throw new MemoryError("DATABASE_FORMAT");
  validateLibrary(db, version);
  return version;
}

function validateContents(db: DatabaseSync, version: number): void {
  if (db.prepare("PRAGMA quick_check").get()?.quick_check !== "ok" || db.prepare("PRAGMA foreign_key_check").get()
    || db.prepare(`SELECT 1 FROM memories m LEFT JOIN memory_events e
      ON m.memory_id=e.memory_id AND m.revision=e.revision
      WHERE e.event_id IS NULL OR (e.action='delete') != m.is_deleted OR (e.action='create') != (m.revision=1) LIMIT 1`).get()
    || db.prepare(`SELECT 1 FROM memory_events e JOIN memories m USING(memory_id) WHERE e.revision>m.revision LIMIT 1`).get()) {
    throw new MemoryError("DATABASE_FORMAT");
  }
  if (version >= 3 && db.prepare(`SELECT 1 FROM memory_evidence JOIN memories USING(memory_id)
    WHERE is_deleted=1 LIMIT 1`).get()) throw new MemoryError("DATABASE_FORMAT");
  if (version >= 4 && db.prepare(`SELECT 1 FROM memory_search s LEFT JOIN memories m ON m.memory_id=s.memory_id
    WHERE m.memory_id IS NULL OR m.is_deleted=1 OR m.body IS NOT s.body LIMIT 1`).get()) throw new MemoryError("DATABASE_FORMAT");
  if (version >= 4 && db.prepare(`SELECT 1 FROM memories m LEFT JOIN
    (SELECT memory_id, count(*) AS n FROM memory_search GROUP BY memory_id) s USING(memory_id)
    WHERE m.is_deleted=0 AND (s.n IS NULL OR s.n != 1) LIMIT 1`).get()) throw new MemoryError("DATABASE_FORMAT");
  // SQLite's integrity checks do not validate application-level JSON or identifier rules.
  const refs = version >= 3 ? evidenceJson : "'[]'";
  const rows = db.prepare(`SELECT m.*, e.event_id, ${refs} AS sources_json FROM memories m
    JOIN memory_events e ON e.memory_id=m.memory_id AND e.revision=m.revision`);
  for (const row of rows.iterate()) {
    if (row.is_deleted === 0) parseRow(row);
    else {
      if (!validId(row.memory_id) || !validId(row.event_id) || !Number.isSafeInteger(row.revision)) throw new MemoryError("DATABASE_FORMAT");
      validateScope({ kind: row.scope_kind, id: row.scope_id } as Scope);
    }
  }
}

function migrateLibrary(db: DatabaseSync, filename: string): void {
  if (transaction(db, () => validateSupportedLibrary(db), "read") === schemaVersion) return;
  transaction(db, () => {
    // Recheck under the writer lock in case another process already migrated it.
    let version = validateSupportedLibrary(db);
    if (version === schemaVersion) return;
    // VACUUM cannot run in a transaction. A second reader sees the same pre-DDL state
    // while BEGIN IMMEDIATE prevents a writer from racing the verified snapshot.
    snapshotFile(filename, `${filename}.pre-v${version}-${randomUUID()}.sqlite`);
    if (version === 1) {
      // Rebuild the table instead of ALTER TABLE: SQLite appends an ALTERed
      // column into sqlite_schema with different formatting, which would make
      // the canonical format check ambiguous. The default preserves the event
      // time as unknown for v1 rows; new writes provide a current epoch timestamp.
      db.exec("ALTER TABLE memory_events RENAME TO memory_events_v1");
      db.exec(schemaV2[1]);
      db.exec("INSERT INTO memory_events (event_id, memory_id, action, revision, created_at) SELECT event_id, memory_id, action, revision, 0 FROM memory_events_v1");
      db.exec("DROP TABLE memory_events_v1");
      db.exec("PRAGMA user_version = 2");
      version = 2;
    }
    if (version === 2) {
      validateLibrary(db, 2);
      db.exec("ALTER TABLE memory_events RENAME TO memory_events_v2");
      db.exec(schemaV3[1]);
      db.exec("INSERT INTO memory_events (event_id, memory_id, action, revision, created_at, writer_kind) SELECT event_id, memory_id, action, revision, created_at, 'legacy' FROM memory_events_v2");
      db.exec("DROP TABLE memory_events_v2");
      db.exec(schemaV3[3]);
      db.exec(schemaV3[4]);
      db.exec("PRAGMA user_version = 3");
      version = 3;
    }
    if (version === 3) {
      validateLibrary(db, 3);
      db.exec(createSearch);
      db.exec("INSERT INTO memory_search (memory_id, body) SELECT memory_id, body FROM memories WHERE is_deleted = 0");
      db.exec(`PRAGMA user_version = ${schemaVersion}`);
      validateLibrary(db);
      validateContents(db, schemaVersion);
      return;
    }
    throw new MemoryError("DATABASE_FORMAT");
  });
}

function inside(root: string, target: string): boolean {
  const path = relative(root, target);
  return !isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`);
}

function platformDataDirectory(): string {
  if (process.platform === "win32") return process.env.LOCALAPPDATA ?? process.env.APPDATA
    ?? resolve(homedir(), "AppData", "Local");
  if (process.platform === "darwin") return join(homedir(), "Library", "Application Support");
  return process.env.XDG_DATA_HOME ?? join(homedir(), ".local", "share");
}

/** Return Dreamora's default database path without creating files or folders. */
export function defaultDatabaseFilename(dataDirectory = platformDataDirectory()): string {
  if (typeof dataDirectory !== "string" || /^[\\/]{2}/u.test(dataDirectory) || !isAbsolute(dataDirectory) || resolve(dataDirectory) !== dataDirectory
    || dataDirectory.includes("\0") || !dataDirectory.isWellFormed()) throw new MemoryError("DATABASE_LOCATION");
  const directory = join(dataDirectory, "Dreamora");
  if (inside(resolve(import.meta.dirname, "../../.."), directory) || inside(process.cwd(), directory)) {
    throw new MemoryError("DATABASE_LOCATION");
  }
  return join(directory, "memory.sqlite");
}

// Require an existing, trusted data directory. Only an exclusively created file may be initialized.
interface FileReservation { readonly fresh: boolean; readonly handle?: number; }

function checkLocation(filename: string): boolean {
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
      return true;
    }
    return false;
  } catch {
    throw new MemoryError("DATABASE_LOCATION");
  }
}

function reserveFile(filename: string): FileReservation {
  if (checkLocation(filename)) return { fresh: false };
  try { return { fresh: true, handle: openSync(filename, "wx", 0o600) }; }
  catch { throw new MemoryError("DATABASE_LOCATION"); }
}

function readOnly(filename: string): DatabaseSync {
  const db = new DatabaseSync(filename, { readOnly: true, timeout: 5000, enableForeignKeyConstraints: true });
  try { db.exec("PRAGMA trusted_schema = OFF"); return db; }
  catch (error) { db.close(); throw error; }
}

function sqliteCode(error: unknown): number | undefined {
  return error instanceof Error && "errcode" in error && typeof error.errcode === "number" ? error.errcode : undefined;
}

// SQLite cannot roll a hot rollback journal back on a read-only connection.
// Allow SQLite itself to recover only a recognized file in the trusted data directory.
function canRecover(filename: string, error: unknown): boolean {
  if (sqliteCode(error) !== 776 /* SQLITE_READONLY_ROLLBACK */) return false;
  const journal = lstatSync(`${filename}-journal`, { throwIfNoEntry: false });
  if (!journal?.isFile() || journal.nlink !== 1 || (process.platform !== "win32" && (journal.mode & 0o077) !== 0)) return false;
  const fd = openSync(filename, "r");
  try {
    const header = Buffer.alloc(72);
    return readSync(fd, header, 0, header.length, 0) === header.length
      && header.toString("ascii", 0, 16) === "SQLite format 3\0"
      && header.readUInt32BE(68) === applicationId && schemaFor(header.readUInt32BE(60)) !== undefined;
  } finally { closeSync(fd); }
}

/** Stage privately beside the destination. Hard-link publication cannot replace an existing path. */
function snapshotFile(source: string, destination: string): void {
  if (!checkLocation(source) || checkLocation(destination)
    || ["-journal", "-wal", "-shm"].some(suffix => lstatSync(destination + suffix, { throwIfNoEntry: false }))) {
    throw new MemoryError("DATABASE_LOCATION");
  }
  const stage = join(dirname(destination), `dreamora-${randomUUID()}.sqlite`);
  let fd: number | undefined;
  try {
    const reader = readOnly(source);
    let version: number;
    try {
      version = validateSupportedLibrary(reader);
      fd = openSync(stage, "wx", 0o600);
      reader.prepare("VACUUM INTO ?").run(stage);
    } finally { reader.close(); }
    fsyncSync(fd);
    const check = readOnly(stage);
    try {
      validateLibrary(check, version);
      validateContents(check, version);
    } finally { check.close(); }
    linkSync(stage, destination);
  } catch (error) {
    if (error instanceof MemoryError) throw error;
    throw new MemoryError("BACKUP_FAILED");
  } finally {
    if (fd !== undefined) {
      try {
        const created = fstatSync(fd, { bigint: true });
        const current = lstatSync(stage, { bigint: true });
        if (created.ino === current.ino && created.dev === current.dev && current.isFile()) unlinkSync(stage);
      } finally { closeSync(fd); }
    }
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

function transaction<T>(db: DatabaseSync, work: () => T, mode: "write" | "read" = "write"): T {
  let started = false;
  try {
    db.exec(mode === "write" ? "BEGIN IMMEDIATE" : "BEGIN");
    started = true;
    const result = work();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    if (started && db.isTransaction) db.exec("ROLLBACK");
    if ([5, 6].includes((sqliteCode(error) ?? 0) & 255)) throw new MemoryError("DATABASE_BUSY");
    throw error;
  }
}

function parseRow(row: Record<string, unknown>): ScopedMemory {
  if (typeof row.tags_json !== "string" || !validBody(row.body) || !validId(row.memory_id) || !validId(row.event_id)
    || typeof row.revision !== "number" || !Number.isSafeInteger(row.revision)) throw new MemoryError("DATABASE_FORMAT");
  let tags: unknown, sources: unknown;
  try {
    tags = JSON.parse(row.tags_json);
    sources = JSON.parse(String(row.sources_json));
  } catch { throw new MemoryError("DATABASE_FORMAT"); }
  if (!validTags(tags) || !validSources(sources)) throw new MemoryError("DATABASE_FORMAT");
  const scope = { kind: row.scope_kind, id: row.scope_id } as Scope;
  validateScope(scope);
  return { scope, memoryId: row.memory_id, eventId: row.event_id, revision: row.revision, body: row.body, tags, sources };
}

// Read body, revision and references from one SQLite statement snapshot.
const evidenceJson = `(SELECT json_group_array(json_object('kind', source_kind, 'id', source_id) ORDER BY source_kind, source_id)
    FROM memory_evidence WHERE memory_id = m.memory_id)`;
const visible = `SELECT m.*, e.event_id, ${evidenceJson} AS sources_json FROM memories m
  JOIN memory_events e ON e.memory_id = m.memory_id AND e.revision = m.revision
  WHERE m.scope_kind = ? AND m.scope_id = ? AND m.is_deleted = 0`;

const words = new Intl.Segmenter("zh-CN", { granularity: "word" });

function searchInput(input: SearchMemoryInput) {
  if (!input || typeof input.query !== "string" || input.query.length > 1000 || !input.query.isWellFormed()
    || input.query.includes("\0")) throw new MemoryError("INVALID_INPUT");
  const { query, limit = 20 } = input;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new MemoryError("INVALID_INPUT");
  return { query, limit };
}

function ftsPhrase(term: string): string {
  return `"${term.replaceAll('"', '""')}"`;
}

type Action = "create" | "update" | "delete";
type WriterKind = "automatic" | "manual";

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
        const readonly = readOnly(filename);
        try { transaction(readonly, () => validateSupportedLibrary(readonly), "read"); }
        catch (error) { if (!canRecover(filename, error)) throw error; }
        finally { readonly.close(); }
      }
      const connection = new DatabaseSync(filename, { timeout: 5000, enableForeignKeyConstraints: true });
      db = connection;
      connection.exec("PRAGMA trusted_schema = OFF");
      if (fresh) {
        transaction(connection, () => {
          if (connection.prepare("SELECT 1 FROM sqlite_schema LIMIT 1").get()) throw new MemoryError("DATABASE_FORMAT");
          for (const sql of schemaV3) connection.exec(sql);
          connection.exec(createSearch);
          connection.exec(`PRAGMA application_id = ${applicationId}; PRAGMA user_version = ${schemaVersion}`);
          validateLibrary(connection);
        });
      } else migrateLibrary(connection, filename);
      return new MemoryStore(connection);
    } catch (error) {
      db?.close();
      removeOwnedReservation(reservation, filename);
      if (error instanceof MemoryError) throw error;
      if ([5, 6].includes((sqliteCode(error) ?? 0) & 255)) throw new MemoryError("DATABASE_BUSY");
      throw new MemoryError("DATABASE_FORMAT");
    } finally {
      if (reservation.handle !== undefined) closeSync(reservation.handle);
    }
  }

  /**
   * Open the user-data library, creating only its Dreamora subdirectory when
   * needed. The optional root is an explicit host-policy override; callers
   * should use it for tests rather than touching a real user library.
   */
  static openDefault(options: OpenDefaultOptions = {}): MemoryStore {
    const filename = defaultDatabaseFilename(options.dataDirectory);
    try {
      const directory = dirname(filename);
      let existing = directory;
      while (!lstatSync(existing, { throwIfNoEntry: false })) {
        const parent = dirname(existing);
        if (parent === existing) throw new MemoryError("DATABASE_LOCATION");
        existing = parent;
      }
      if (relative(realpathSync.native(existing), existing) !== "") throw new MemoryError("DATABASE_LOCATION");
      mkdirSync(directory, { recursive: true, mode: 0o700 });
    } catch { throw new MemoryError("DATABASE_LOCATION"); }
    return MemoryStore.open(filename);
  }

  close(): void { if (this.#db.isOpen) this.#db.close(); }

  /** Full-library operation, covering every scope. Never use this for an ordinary scope export. */
  backupTo(destination: string): void {
    if (!this.#db.isOpen) throw new MemoryError("CLOSED");
    const filename = this.#db.location();
    if (!filename) throw new MemoryError("DATABASE_LOCATION");
    snapshotFile(filename, destination);
  }

  /** Materialize an independent file; the host must warn before switching to older data. */
  static restoreBackup(source: string, destination: string, options: { readonly acknowledgeRollback: true }): void {
    if (options?.acknowledgeRollback !== true) throw new MemoryError("INVALID_INPUT");
    snapshotFile(source, destination);
  }

  #check(scope: Scope): void {
    if (!this.#db.isOpen) throw new MemoryError("CLOSED");
    validateScope(scope);
  }

  exportJson(scope: Scope): string {
    this.#check(scope);
    return exportJson(this.#db, scope);
  }

  exportMarkdown(scope: Scope): string {
    return exportMarkdown(this.list(scope));
  }

  previewImport(scope: Scope, text: string): ImportPreview {
    this.#check(scope);
    const bundle = parseExportBundle(text);
    return transaction(this.#db, () => previewImport(this.#db, scope, bundle), "read");
  }

  /** Insert only new identities. A conflicting live record or tombstone always wins locally. */
  importJson(scope: Scope, text: string): ImportResult {
    this.#check(scope);
    const bundle = parseExportBundle(text);
    return transaction(this.#db, () => applyImport(this.#db, scope, bundle));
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

  /** Literal, case-sensitive substring; FTS5 trigram handles 3+ code points. */
  search(scope: Scope, input: SearchMemoryInput): ScopedMemory[] {
    this.#check(scope);
    const { query, limit } = searchInput(input);
    if (!query.trim()) return [];
    return this.#match(scope, [query], limit);
  }

  /** Segment the query only. Every distinct word must occur literally in the same live body. */
  searchWords(scope: Scope, input: SearchMemoryInput): ScopedMemory[] {
    this.#check(scope);
    const { query, limit } = searchInput(input);
    const terms = new Set<string>();
    for (const word of words.segment(query)) {
      if (word.isWordLike) terms.add(word.segment);
      if (terms.size > 16) throw new MemoryError("INVALID_INPUT");
    }
    return terms.size ? this.#match(scope, [...terms], limit, query.trim()) : [];
  }

  #match(scope: Scope, terms: string[], limit: number, phrase?: string): ScopedMemory[] {
    const indexed = terms.filter(term => [...term].length >= 3);
    const args = [scope.kind, scope.id];
    let sql = visible;
    if (indexed.length) {
      sql += " AND m.memory_id IN (SELECT memory_id FROM memory_search WHERE memory_search MATCH ?)";
      args.push(indexed.map(ftsPhrase).join(" AND "));
    }
    // Keep the final match and ordering on the authorized, current records, before LIMIT.
    sql += " AND instr(m.body, ?) > 0".repeat(terms.length);
    args.push(...terms);
    if (phrase !== undefined) {
      sql += " ORDER BY (instr(m.body, ?) > 0) DESC, length(m.body), m.memory_id";
      args.push(phrase);
    } else sql += " ORDER BY m.memory_id";
    return this.#db.prepare(`${sql} LIMIT ?`).all(...args, limit).map(parseRow);
  }

  create(scope: Scope, input: CreateMemoryInput): MemoryReceipt {
    this.#check(scope);
    if (!input || !validBody(input.body) || (input.tags !== undefined && !validTags(input.tags))
      || (input.sources !== undefined && !validSources(input.sources))) throw new MemoryError("INVALID_INPUT");
    return this.#write(scope, input.memoryId, input.eventId, "create", 0, input.body, input.tags ?? [],
      { addSources: input.sources ?? [] }, "automatic");
  }

  update(scope: Scope, memoryId: string, input: UpdateMemoryInput): MemoryReceipt {
    return this.#update(scope, memoryId, input, "automatic");
  }

  /** Versioned manual correction; stale background work will fail its revision check. */
  correct(scope: Scope, memoryId: string, input: UpdateMemoryInput): MemoryReceipt {
    return this.#update(scope, memoryId, input, "manual");
  }

  #update(scope: Scope, memoryId: string, input: UpdateMemoryInput, writer: WriterKind): MemoryReceipt {
    this.#check(scope);
    if (!input || (input.body === undefined && input.tags === undefined && !input.addSources?.length && !input.removeSources?.length)
      || (input.body !== undefined && !validBody(input.body)) || (input.tags !== undefined && !validTags(input.tags))
      || (input.addSources !== undefined && !validSources(input.addSources))
      || (input.removeSources !== undefined && !validSources(input.removeSources))
      || (input.addSources !== undefined && input.removeSources !== undefined
        && input.addSources.some(add => input.removeSources!.some(remove => add.kind === remove.kind && add.id === remove.id)))) {
      throw new MemoryError("INVALID_INPUT");
    }
    return this.#write(scope, memoryId, input.eventId, "update", input.revision, input.body, input.tags,
      { addSources: input.addSources ?? [], removeSources: input.removeSources ?? [] }, writer);
  }

  remove(scope: Scope, memoryId: string, input: RemoveMemoryInput): MemoryReceipt {
    this.#check(scope);
    if (!input) throw new MemoryError("INVALID_INPUT");
    return this.#write(scope, memoryId, input.eventId, "delete", input.revision, undefined, undefined, {}, "manual");
  }

  #write(scope: Scope, id: string, event: string, action: Action, base: number, body: string | undefined,
    tags: readonly string[] | undefined, sources: SourceChanges, writerKind: WriterKind): MemoryReceipt {
    if (!validId(id) || !validId(event) || !Number.isSafeInteger(base) || base >= Number.MAX_SAFE_INTEGER
      || (action !== "create" && base < 1)) throw new MemoryError("INVALID_INPUT");
    const revision = base + 1;
    return transaction(this.#db, () => {
      const seen = this.#db.prepare(`SELECT e.memory_id, e.action, e.revision, e.writer_kind, m.scope_kind, m.scope_id
        FROM memory_events e JOIN memories m ON e.memory_id = m.memory_id WHERE e.event_id = ?`).get(event);
      if (seen) {
        if (seen.scope_kind !== scope.kind || seen.scope_id !== scope.id || seen.memory_id !== id
          || seen.action !== action || seen.revision !== revision
          || (seen.writer_kind !== "legacy" && seen.writer_kind !== writerKind)) throw new MemoryError("EVENT_CONFLICT");
        // An acknowledgment identifies the original operation; it never returns or reapplies a payload.
        return { outcome: "replayed", revision };
      }
      if (action === "create") {
        const inserted = this.#db.prepare(`INSERT INTO memories (memory_id, scope_kind, scope_id, revision, body, tags_json)
          VALUES (?, ?, ?, 1, ?, ?) ON CONFLICT(memory_id) DO NOTHING`).run(id, scope.kind, scope.id, body!, JSON.stringify(tags));
        if (inserted.changes !== 1) throw new MemoryError("EVENT_CONFLICT");
        this.#db.prepare("INSERT INTO memory_search (memory_id, body) VALUES (?, ?)").run(id, body!);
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
        if (deleting || body !== undefined) {
          this.#db.prepare("DELETE FROM memory_search WHERE memory_id = ?").run(id);
          if (!deleting) this.#db.prepare("INSERT INTO memory_search (memory_id, body) VALUES (?, ?)").run(id, body!);
        }
      }
      this.#db.prepare("INSERT INTO memory_events (event_id, memory_id, action, revision, created_at, writer_kind) VALUES (?, ?, ?, ?, ?, ?)")
        .run(event, id, action, revision, Date.now(), writerKind);
      if (action === "delete") {
        this.#db.prepare("DELETE FROM memory_evidence WHERE memory_id = ?").run(id);
      } else {
        const insertSource = this.#db.prepare("INSERT INTO memory_evidence (memory_id, source_kind, source_id) VALUES (?, ?, ?) ON CONFLICT DO NOTHING");
        for (const source of sources.addSources ?? []) insertSource.run(id, source.kind, source.id);
        const removeSource = this.#db.prepare("DELETE FROM memory_evidence WHERE memory_id = ? AND source_kind = ? AND source_id = ?");
        for (const source of sources.removeSources ?? []) removeSource.run(id, source.kind, source.id);
        if (sources.addSources?.length && this.#db.prepare("SELECT 1 FROM memory_evidence WHERE memory_id = ? LIMIT 1 OFFSET ?")
          .get(id, maxSources)) throw new MemoryError("INVALID_INPUT");
      }
      return { outcome: action === "delete" ? "deleted" : "written", revision };
    });
  }
}
