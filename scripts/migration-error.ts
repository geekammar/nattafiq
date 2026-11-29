/**
 * Format a migration failure for the operator log.
 *
 * Background (B01 staging-migrate diagnosis): scripts/migrate.ts used
 * to print only `err.message`. Drizzle wraps every failed query in a
 * DrizzleQueryError whose message is just "Failed query: <sql>" — the
 * PostgreSQL error that actually explains the failure (code 42501,
 * detail, hint) lives on `err.cause` and was swallowed. Both staging
 * failures (missing CREATE ON DATABASE, missing DML on the journal
 * table) were diagnosable only from the pg error, not from the message.
 *
 * This formatter walks the cause chain and prints the structured pg
 * fields (code, severity, detail, hint, schema, table, constraint,
 * position) alongside each message. It NEVER prints a connection
 * string: any postgres:// URL embedded in a message is redacted.
 * Migration SQL itself contains no secrets, so the query text in the
 * message is safe to print.
 */

interface ErrorLike {
  message?: unknown;
  code?: unknown;
  severity?: unknown;
  detail?: unknown;
  hint?: unknown;
  schema?: unknown;
  table?: unknown;
  constraint?: unknown;
  position?: unknown;
  cause?: unknown;
}

const MAX_CAUSE_DEPTH = 5;

function redactSecrets(text: string): string {
  return text.replace(/postgres(ql)?:\/\/[^\s'"]*/gi, "[redacted-connection-string]");
}

function appendField(lines: string[], name: string, value: unknown): void {
  if (typeof value === "string" && value.length > 0) {
    lines.push(`  ${name}: ${value}`);
  } else if (typeof value === "number") {
    lines.push(`  ${name}: ${String(value)}`);
  }
}

export function formatMigrationError(err: unknown): string {
  const lines: string[] = ["Migration failed:"];
  const seen = new Set<object>();
  let current: unknown = err;
  let depth = 0;
  while (current !== null && current !== undefined && depth < MAX_CAUSE_DEPTH) {
    if (typeof current !== "object") {
      lines.push(`  ${String(current)}`);
      break;
    }
    if (seen.has(current)) {
      lines.push("  (cause cycle detected)");
      break;
    }
    seen.add(current);
    const e = current as ErrorLike;
    if (typeof e.message === "string" && e.message.length > 0) {
      lines.push(`  message: ${redactSecrets(e.message)}`);
    }
    appendField(lines, "code", e.code);
    appendField(lines, "severity", e.severity);
    appendField(lines, "detail", e.detail);
    appendField(lines, "hint", e.hint);
    appendField(lines, "schema", e.schema);
    appendField(lines, "table", e.table);
    appendField(lines, "constraint", e.constraint);
    appendField(lines, "position", e.position);
    current = e.cause;
    depth += 1;
  }
  return lines.join("\n");
}
