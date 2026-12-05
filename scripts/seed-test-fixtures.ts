/**
 * Seed synthetic test fixtures — LOCAL / CI TEST DATABASES ONLY.
 *
 * Refuses to run when NODE_ENV=production, or when the DATABASE_URL
 * looks like a non-local / production database. Synthetic users only —
 * no real people, no real data.
 *
 * Usage: DATABASE_URL=postgres://... pnpm seed:test-fixtures
 */
import { Client } from "pg";

const FIXTURES = [
  { id: "00000000-0000-4000-8000-000000000001", issuer: "dev-fixture", authSubject: "fixture-organizer", displayName: "منظّم تجريبي" },
  { id: "00000000-0000-4000-8000-000000000002", issuer: "dev-fixture", authSubject: "fixture-buyer", displayName: "مشترٍ تجريبي" },
  { id: "00000000-0000-4000-8000-000000000003", issuer: "dev-fixture", authSubject: "fixture-admin", displayName: "مسؤول تجريبي" },
  { id: "00000000-0000-4000-8000-000000000004", issuer: "dev-fixture", authSubject: "fixture-buyer-2", displayName: "مشترٍ تجريبي ثانٍ" },
  { id: "00000000-0000-4000-8000-000000000005", issuer: "dev-fixture", authSubject: "fixture-organizer-2", displayName: "منظّم تجريبي ثانٍ" },
  // Suspended buyer — B02 repair workstream 4 (member-access e2e).
  { id: "00000000-0000-4000-8000-000000000008", issuer: "dev-fixture", authSubject: "fixture-suspended-buyer", displayName: "مشترٍ موقوف تجريبي" },
  // Third/fourth organizers — the refresh e2e suite (tests/e2e/b01-refresh.spec.ts)
  // uses these so its group creations do not share the 5/24h per-account
  // budget with b01.spec.ts (see docs/DEPLOYMENT.md §5 / spec headers).
  { id: "00000000-0000-4000-8000-000000000006", issuer: "dev-fixture", authSubject: "fixture-organizer-3", displayName: "منظّم تجريبي ثالث" },
  { id: "00000000-0000-4000-8000-000000000007", issuer: "dev-fixture", authSubject: "fixture-organizer-4", displayName: "منظّم تجريبي رابع" },
];

/**
 * Refuse anything that is not a local/disposable database. The host is
 * parsed from the URL — a substring test is not enough, because the
 * scheme itself ("postgres://") contains "postgres:".
 */
function looksLikeProduction(url: string): boolean {
  const lower = url.toLowerCase();
  if (lower.includes("neon.tech") || lower.includes("prod")) return true;
  let host = "";
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return true; // Unparseable URL — refuse rather than guess.
  }
  const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "postgres", "db"]);
  return !LOCAL_HOSTS.has(host);
}

async function main(): Promise<void> {
  if (process.env.NODE_ENV === "production") {
    throw new Error("seed-test-fixtures refuses to run in production");
  }
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  if (looksLikeProduction(url)) {
    throw new Error("DATABASE_URL looks like a production database — refusing to seed");
  }
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    for (const f of FIXTURES) {
      // Explicit ids: the DevFixtureAdapter actors carry these exact
      // UUIDs (src/infra/auth/adapter.ts), and groups/participations
      // FK-reference users.id — a random id here would break every
      // fixture-actor write with an FK violation.
      await client.query(
        `INSERT INTO users (id, issuer, auth_subject, display_name)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (issuer, auth_subject) DO NOTHING`,
        [f.id, f.issuer, f.authSubject, f.displayName],
      );
    }
    console.log(`Seeded ${FIXTURES.length} synthetic fixture users (dev-fixture issuer).`);
  } finally {
    await client.end();
  }
}

main().catch((err: unknown) => {
  console.error("Seed failed:", err instanceof Error ? err.message : err);
  process.exit(1);
});
