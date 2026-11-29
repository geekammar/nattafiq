import nextPlugin from "@next/eslint-plugin-next";
import tseslint from "typescript-eslint";
import { defineConfig } from "eslint/config";

// NOTE: we use @next/eslint-plugin-next directly (flatConfig) instead of
// eslint-config-next: the latter loads @rushstack/eslint-patch, which fails
// under ESLint 9.34+/pnpm ("Failed to patch ESLint because the calling
// module was not recognized"). The plugin's own flat config is identical
// in rules. Revisit if eslint-config-next drops the patch.
export default defineConfig([
  nextPlugin.flatConfig.recommended,
  nextPlugin.flatConfig.coreWebVitals,
  ...tseslint.configs.recommended,
  {
    rules: {
      // No un-annotated `any`. If a value genuinely cannot be typed, the
      // justification must sit in a comment next to it.
      "@typescript-eslint/no-explicit-any": "error",
      "no-console": ["warn", { allow: ["warn", "error"] }],
    },
  },
  {
    files: ["scripts/**/*.ts"],
    rules: {
      // CLI scripts may print progress to stdout.
      "no-console": "off",
    },
  },
  {
    ignores: ["node_modules/**", ".next/**", "drizzle/**", "coverage/**", "next-env.d.ts"],
  },
]);
