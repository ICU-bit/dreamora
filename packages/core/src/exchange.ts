import type { DatabaseSync } from "node:sqlite";
import type { MemorySource, Scope, ScopedMemory } from "./index.js";
import { MemoryError, validBody, validId, validSources, validTags, validateScope } from "./validation.js";

interface RecordIdentity {
  readonly memoryId: string;
  readonly revision: number;
  readonly eventId: string;
  readonly createdAt: number;
  readonly writerKind: "automatic" | "manual" | "legacy";
}

/** A portable current state, not a full event log or an authorization grant. */
export type MemoryExportRecord = RecordIdentity & (
  | { readonly action: "delete"; readonly deleted: true }
  | { readonly action: "create" | "update"; readonly body: string;
      readonly tags: readonly string[]; readonly sources: readonly MemorySource[] }
);

export interface MemoryExportBundle {
  readonly format: "dreamora-memory";
  readonly version: 1;
  readonly sourceScope: Scope;
  readonly records: readonly MemoryExportRecord[];
}

export interface ImportConflict {
  readonly memoryId: string;
  readonly reason: "scope-mismatch" | "different-record" | "event-id-conflict";
}

interface ImportSummary {
  readonly sourceScope: Scope;
  readonly targetScope: Scope;
  readonly total: number;
  readonly unchanged: number;
  readonly conflicts: readonly ImportConflict[];
}

export interface ImportPreview extends ImportSummary { readonly wouldInsert: number }
export interface ImportResult extends ImportSummary { readonly inserted: number }

const maxRecords = 10_000;
const maxLength = 20_000_000;
const recordKeys = ["memoryId", "eventId", "revision", "createdAt", "writerKind", "action"];

function exact(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    && Object.keys(value).length === keys.length && keys.every(k => Object.hasOwn(value, k));
}

function parseRecord(raw: unknown): MemoryExportRecord {
  if (!exact(raw, [...recordKeys, "deleted"]) && !exact(raw, [...recordKeys, "body", "tags", "sources"])) {
    throw new MemoryError("INVALID_INPUT");
  }
  const { memoryId, eventId, revision, createdAt, writerKind, action, body, tags, sources } = raw;
  if (!validId(memoryId) || !validId(eventId) || typeof revision !== "number" || !Number.isSafeInteger(revision)
    || revision < 1 || (revision === 1) !== (action === "create")
    || typeof createdAt !== "number" || !Number.isSafeInteger(createdAt) || createdAt < 0
    || (writerKind !== "legacy" && writerKind !== "automatic" && writerKind !== "manual")) {
    throw new MemoryError("INVALID_INPUT");
  }
  const identity: RecordIdentity = { memoryId, eventId, revision, createdAt, writerKind };
  if (raw.deleted === true && action === "delete") return { ...identity, action, deleted: true };
  if ((action !== "create" && action !== "update") || !validBody(body) || !validTags(tags) || !validSources(sources)) {
    throw new MemoryError("INVALID_INPUT");
  }
  // Source order and JSON object key order are not evidence. Avoid locale-dependent comparisons.
  const ordered = sources.map(({ kind, id }) => ({ kind, id })).sort((a, b) =>
    Buffer.compare(Buffer.from(`${a.kind}\0${a.id}`), Buffer.from(`${b.kind}\0${b.id}`)));
  return { ...identity, action, body, tags, sources: ordered };
}

export function parseExportBundle(text: string): MemoryExportBundle {
  if (typeof text !== "string" || text.length > maxLength || !text.isWellFormed()) throw new MemoryError("INVALID_INPUT");
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { throw new MemoryError("INVALID_INPUT"); }
  if (!exact(raw, ["format", "version", "sourceScope", "records"]) || raw.format !== "dreamora-memory"
    || raw.version !== 1 || !Array.isArray(raw.records) || raw.records.length > maxRecords) throw new MemoryError("INVALID_INPUT");
  const sourceScope = raw.sourceScope as Scope;
  try { validateScope(sourceScope); } catch { throw new MemoryError("INVALID_INPUT"); }
  const records = raw.records.map(parseRecord);
  if (new Set(records.map(r => r.memoryId)).size !== records.length || new Set(records.map(r => r.eventId)).size !== records.length) {
    throw new MemoryError("INVALID_INPUT");
  }
  return { format: raw.format, version: raw.version, sourceScope, records };
}

// A missing current event is an error, not a reason to silently omit a memory from an export.
const current = `SELECT m.memory_id, m.revision, m.is_deleted, m.body, m.tags_json,
  e.event_id, e.created_at, e.writer_kind, e.action,
  (SELECT json_group_array(json_object('kind', source_kind, 'id', source_id))
   FROM memory_evidence WHERE memory_id = m.memory_id) AS sources_json
  FROM memories m LEFT JOIN memory_events e ON e.memory_id = m.memory_id AND e.revision = m.revision
  WHERE m.scope_kind = ? AND m.scope_id = ?`;

function fromRow(row: Record<string, unknown>): MemoryExportRecord {
  try {
    const state = row.is_deleted === 1 ? { deleted: true } : {
      body: row.body, tags: JSON.parse(String(row.tags_json)), sources: JSON.parse(String(row.sources_json)),
    };
    return parseRecord({ memoryId: row.memory_id, eventId: row.event_id, revision: row.revision,
      action: row.action, writerKind: row.writer_kind, createdAt: row.created_at, ...state });
  } catch { throw new MemoryError("DATABASE_FORMAT"); }
}

export function exportJson(db: DatabaseSync, scope: Scope): string {
  const sourceScope = { kind: scope.kind, id: scope.id };
  const prefix = JSON.stringify({ format: "dreamora-memory", version: 1, sourceScope }).slice(0, -1) + ',"records":[';
  let length = prefix.length + 2;
  const parts: string[] = [];
  for (const row of db.prepare(`${current} ORDER BY m.memory_id`).iterate(scope.kind, scope.id)) {
    const item = JSON.stringify(fromRow(row));
    length += item.length + (parts.length ? 1 : 0);
    if (parts.length >= maxRecords || length > maxLength) throw new MemoryError("EXPORT_LIMIT");
    parts.push(item);
  }
  return prefix + parts.join(",") + "]}";
}

export function exportMarkdown(memories: readonly ScopedMemory[]): string {
  // All user text is indented code, never live links, HTML or Markdown directives.
  const lines = ["# Dreamora", ""];
  for (const [i, memory] of memories.entries()) {
    lines.push(`## ${i + 1} · rev ${memory.revision}`, "",
      ...memory.body.split(/\r\n?|\n/u).map(line => `    ${line}`), "");
    if (memory.tags.length) lines.push(`    ${memory.tags.join(" · ")}`, "");
  }
  return lines.join("\n");
}

function plan(db: DatabaseSync, scope: Scope, bundle: MemoryExportBundle) {
  const { sourceScope, records } = bundle;
  const sameScope = scope.kind === sourceScope.kind && scope.id === sourceScope.id;
  const conflicts: ImportConflict[] = [];
  const inserts: MemoryExportRecord[] = [];
  const byId = db.prepare(`${current} AND m.memory_id = ?`);
  const usedId = db.prepare("SELECT 1 FROM memories WHERE memory_id = ?");
  const usedEvent = db.prepare("SELECT 1 FROM memory_events WHERE event_id = ?");
  let unchanged = 0;
  for (const record of records) {
    const { memoryId, eventId } = record;
    if (!sameScope) { conflicts.push({ memoryId, reason: "scope-mismatch" }); continue; }
    const local = byId.get(scope.kind, scope.id, memoryId);
    if (local && JSON.stringify(fromRow(local)) === JSON.stringify(record)) unchanged++;
    else if (local || usedId.get(memoryId)) conflicts.push({ memoryId, reason: "different-record" });
    else if (usedEvent.get(eventId)) conflicts.push({ memoryId, reason: "event-id-conflict" });
    else inserts.push(record);
  }
  return { summary: { sourceScope, targetScope: { ...scope }, total: records.length, unchanged, conflicts }, inserts };
}

export function previewImport(db: DatabaseSync, scope: Scope, bundle: MemoryExportBundle): ImportPreview {
  const { summary, inserts } = plan(db, scope, bundle);
  return { ...summary, wouldInsert: inserts.length };
}

/** Must run under the caller's write transaction: never trust an earlier preview. */
export function applyImport(db: DatabaseSync, scope: Scope, bundle: MemoryExportBundle): ImportResult {
  const { summary, inserts } = plan(db, scope, bundle);
  const insert = db.prepare(`INSERT INTO memories (memory_id, scope_kind, scope_id, revision, body, tags_json, is_deleted)
    VALUES (?, ?, ?, ?, ?, ?, ?)`);
  const event = db.prepare(`INSERT INTO memory_events (event_id, memory_id, action, revision, created_at, writer_kind)
    VALUES (?, ?, ?, ?, ?, ?)`);
  const source = db.prepare("INSERT INTO memory_evidence (memory_id, source_kind, source_id) VALUES (?, ?, ?)");
  const index = db.prepare("INSERT INTO memory_search (memory_id, body) VALUES (?, ?)");
  for (const r of inserts) {
    const deleted = r.action === "delete";
    insert.run(r.memoryId, scope.kind, scope.id, r.revision, deleted ? null : r.body, deleted ? null : JSON.stringify(r.tags), deleted ? 1 : 0);
    event.run(r.eventId, r.memoryId, r.action, r.revision, r.createdAt, r.writerKind);
    if (!deleted) {
      for (const ref of r.sources) source.run(r.memoryId, ref.kind, ref.id);
      index.run(r.memoryId, r.body);
    }
  }
  return { ...summary, inserted: inserts.length };
}
