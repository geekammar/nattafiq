/**
 * Unit tests for the migration error formatter (scripts/migration-error.ts).
 * The formatter must surface the pg cause chain (code/detail/hint) that
 * DrizzleQueryError hides, and must never leak a connection string.
 */
import { describe, expect, it } from "vitest";
import { formatMigrationError } from "../../scripts/migration-error";

describe("formatMigrationError", () => {
  it("prints the wrapper message plus the pg cause fields", () => {
    // Shape of a real failure: DrizzleQueryError wrapping a pg error.
    const pgError = Object.assign(new Error("permission denied for schema drizzle"), {
      code: "42501",
      severity: "ERROR",
      detail: undefined,
      hint: undefined,
      schema: "drizzle",
    });
    const wrapper = Object.assign(
      new Error('Failed query: CREATE SCHEMA IF NOT EXISTS "drizzle"\nparams: '),
      { cause: pgError },
    );
    const out = formatMigrationError(wrapper);
    expect(out).toContain("Migration failed:");
    expect(out).toContain('Failed query: CREATE SCHEMA IF NOT EXISTS "drizzle"');
    expect(out).toContain("code: 42501");
    expect(out).toContain("severity: ERROR");
    expect(out).toContain("schema: drizzle");
  });

  it("walks a multi-level cause chain", () => {
    const root = Object.assign(new Error("journal table is not readable"), {
      code: "42501",
      detail: "Permission denied for table __drizzle_migrations",
    });
    const mid = Object.assign(new Error("Failed query: select id, hash, created_at"), {
      cause: root,
    });
    const out = formatMigrationError(mid);
    expect(out).toContain("code: 42501");
    expect(out).toContain("detail: Permission denied for table __drizzle_migrations");
  });

  it("redacts connection strings and handles non-Error input", () => {
    const err = new Error(
      "could not connect to postgres://user:secret@host/db while migrating",
    );
    const out = formatMigrationError(err);
    expect(out).not.toContain("postgres://");
    expect(out).not.toContain("secret@host");
    expect(out).toContain("[redacted-connection-string]");
    expect(formatMigrationError("plain string failure")).toContain("plain string failure");
    expect(formatMigrationError(null)).toContain("Migration failed:");
  });
});
