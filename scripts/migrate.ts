/**
 * Run Drizzle migrations — CI / operator use ONLY.
 *
 * - Uses MIGRATION_DATABASE_URL (never the runtime DATABASE_URL).
 * - Takes a PostgreSQL advisory lock so two migration runs cannot race.
 * - Never runs on app startup or build.
 * - Expand-compatible migrations only; no destructive down-migrations.
 *
 * Usage: pnpm db:migrate
 */
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client } from "pg";
import { formatMigrationError } from "./migration-error";

const MIGRATION_LOCK_KEY = 20261129; // nattafiq migration advisory lock

async function main(): Promise<void> {
  const url = process.env.MIGRATION_DATABASE_URL;
  if (!url) {
    throw new Error("MIGRATION_DATABASE_URL is not set — refusing to migrate");
  }
  if (process.env.NODE_ENV === "production" && !process.env.MIGRATION_APPROVED) {
    throw new Error(
      "Production migration requires MIGRATION_APPROVED=true (protected CI environment approval + exact SHA)",
    );
  }
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    // Advisory lock: blocks concurrent migrators for the whole session.
    await client.query("SELECT pg_advisory_lock($1)", [MIGRATION_LOCK_KEY]);
    try {
      const db = drizzle(client);
      await migrate(db, { migrationsFolder: "./drizzle" });
      console.log("Migrations applied successfully.");
    } finally {
      await client.query("SELECT pg_advisory_unlock($1)", [MIGRATION_LOCK_KEY]);
    }
  } finally {
    await client.end();
  }
}

main().catch((err: unknown) => {
  // Print the full cause chain (pg code/detail/hint), not just the
  // Drizzle wrapper message — see scripts/migration-error.ts. Never
  // prints connection strings or secrets.
  console.error(formatMigrationError(err));
  process.exit(1);
});
