import type { MemorySource, Scope } from "./index.js";

export type MemoryErrorCode = "CLOSED" | "INVALID_SCOPE" | "INVALID_INPUT" | "DATABASE_LOCATION"
  | "DATABASE_FORMAT" | "NOT_FOUND" | "REVISION_CONFLICT" | "EVENT_CONFLICT" | "MEMORY_DELETED"
  | "BACKUP_FAILED" | "DATABASE_BUSY" | "EXPORT_LIMIT";

export class MemoryError extends Error {
  override readonly name = "MemoryError";
  constructor(readonly code: MemoryErrorCode) { super(code); }
}

export function validId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 512 && value.isWellFormed()
    && value.trim() === value && value.normalize("NFC") === value && !/[\u0000-\u001f\u007f\u2028\u2029]/u.test(value);
}

export function validateScope(scope: Scope): void {
  if (!scope || typeof scope !== "object" || !Object.hasOwn(scope, "kind") || !Object.hasOwn(scope, "id")
    || Object.keys(scope).length !== 2 || !(scope.kind === "global" ? scope.id === "user:$local"
      : (scope.kind === "workspace" || scope.kind === "project") && validId(scope.id))) throw new MemoryError("INVALID_SCOPE");
}

export function validBody(value: unknown): value is string {
  return typeof value === "string" && value.length <= 2000 && value.trim().length > 0 && value.isWellFormed() && !value.includes("\0");
}

export function validTags(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= 32 && [...value].every(tag => validId(tag) && tag.length <= 64);
}

export const maxSources = 128;
export function validSources(value: unknown): value is readonly MemorySource[] {
  if (!Array.isArray(value) || value.length > maxSources) return false;
  const keys = new Set<string>();
  for (const source of value) {
    if (!source || typeof source !== "object" || !Object.hasOwn(source, "kind") || !Object.hasOwn(source, "id")
      || Object.keys(source).length !== 2 || !["message", "import", "manual"].includes(source.kind)
      || !validId(source.id)) return false;
    keys.add(`${source.kind}\0${source.id}`);
  }
  return keys.size === value.length;
}
