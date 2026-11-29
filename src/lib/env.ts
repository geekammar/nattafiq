/**
 * Environment validation — fail closed in production, permissive in
 * dev/test with clear warnings. Never log secret values.
 */
import { z } from "zod";

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  APP_URL: z.string().url().default("http://localhost:3000"),
  DATABASE_URL: z.string().min(1).optional(),
  MIGRATION_DATABASE_URL: z.string().min(1).optional(),
  NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: z.string().optional(),
  CLERK_SECRET_KEY: z.string().optional(),
  // Admin allowlist: comma-separated Clerk user ids, provisioned
  // out-of-band. Empty means nobody is admin (fail closed).
  ADMIN_ALLOWLIST: z.string().optional(),
  PAYMENT_INSTRUCTIONS_KEY_V1: z.string().optional(),
  // AES-256-GCM key for private contact data (users.contact_private,
  // supplier_references.private_contact), base64 of 32 random bytes.
  // Separate key from payment instructions (key separation). If absent,
  // private contacts cannot be stored at all — never plaintext.
  CONTACT_ENCRYPTION_KEY_V1: z.string().optional(),
  DEPLOY_SHA: z.string().default("dev-local"),
  FEATURE_PRIVATE_EXTERNAL_PAYMENT: z.enum(["true", "false"]).default("false"),
  FEATURE_DEPOSIT_COD: z.enum(["true", "false"]).default("false"),
  FEATURE_PROTECTED_PAYMENT: z.enum(["true", "false"]).default("false"),
  FEATURE_MANAGED_BUYING: z.enum(["true", "false"]).default("false"),
  ALLOW_DEV_AUTH_FIXTURES: z.enum(["true", "false"]).default("false"),
  LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
});

export type AppEnv = z.infer<typeof envSchema>;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): AppEnv {
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    throw new Error(`Invalid environment: ${parsed.error.issues.map((i) => i.path.join(".")).join(", ")}`);
  }
  const env = parsed.data;
  if (env.NODE_ENV === "production") {
    // Fail closed: production must not run without its database.
    // Missing auth-provider keys do NOT stop the public app or healthz —
    // instead the auth adapter fails closed (AuthNotConfigured) the moment
    // any authenticated route is hit. Clerk is a candidate, not verified,
    // so no production deployment can rely on it yet.
    if (!env.DATABASE_URL) {
      throw new Error("Production configuration missing: DATABASE_URL");
    }
    if (!env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY || !env.CLERK_SECRET_KEY) {
      console.error(
        "[env] Clerk keys are not set in production — authenticated routes will fail closed",
      );
    }
    if (env.ALLOW_DEV_AUTH_FIXTURES === "true") {
      throw new Error("ALLOW_DEV_AUTH_FIXTURES must never be true in production");
    }
  } else if (env.NODE_ENV !== "test") {
    if (!env.DATABASE_URL) {
      console.warn("[env] DATABASE_URL is not set — health endpoint will report db=not_configured");
    }
    if (!env.CLERK_SECRET_KEY) {
      console.warn("[env] Clerk keys are not set — auth adapter will fail closed");
    }
  }
  return env;
}

/** Build SHA for the health endpoint. Never a secret. */
export function buildSha(env: Pick<AppEnv, "DEPLOY_SHA">): string {
  return (
    process.env.VERCEL_GIT_COMMIT_SHA ??
    (env.DEPLOY_SHA && env.DEPLOY_SHA !== "" ? env.DEPLOY_SHA : "dev-local")
  );
}
