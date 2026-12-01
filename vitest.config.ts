import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { defineConfig } from "vitest/config";

const require = createRequire(import.meta.url);

/**
 * Resolve a dynamic client package's `/client` subpath to its shipped source
 * entry. Published client packages expose that subpath as a loader
 * registration bundle, which a direct test import cannot execute; the source
 * entry is the same code the harness's tsconfig paths resolve in its own
 * monorepo. Production bundles resolve the loader registration, so this
 * plugin applies to tests only.
 */
const clientSourcePlugin = {
  name: "client-source",
  enforce: "pre",
  resolveId(source: string) {
    if (
      !source.startsWith("@deepseek-ai/dsh-client-") ||
      !source.endsWith("/client")
    )
      return null;
    const packageName = source.slice(0, -"/client".length);
    try {
      const packageJson = require.resolve(`${packageName}/package.json`);
      const entry = join(dirname(packageJson), "src/client/index.ts");
      return existsSync(entry) ? entry : null;
    } catch {
      return null;
    }
  },
};

export default defineConfig({
  plugins: [clientSourcePlugin],
  oxc: {
    jsx: { runtime: "automatic" },
  },
  resolve: {
    dedupe: ["react", "react-dom"],
  },
  test: {
    // The published harness client packages ship their CSS modules and keep
    // their runtime third-party imports in `devDependencies` (the shell bundles
    // them). A registry install must be transformed here: left external, Node
    // loads `lib/index.js` directly and throws ERR_UNKNOWN_FILE_EXTENSION on
    // `.module.css`, while its bare imports need the devDependencies that
    // mirror them in this manifest.
    server: { deps: { inline: [/@deepseek-ai\/dsh-client-/] } },
    include: ["tests/**/*.spec.{ts,tsx}"],
    setupFiles: ["tests/client/setup.ts"],
    coverage: {
      provider: "v8",
      include: ["src/**/*.{ts,tsx}"],
      // The package entry is a pure re-export module and declarations are
      // types-only. `contract.ts` is a type-only wire surface (no runtime
      // statements), so it would otherwise report 0% forever.
      exclude: ["src/index.ts", "src/contract.ts", "src/**/*.d.ts"],
      // Ratchet floors, set just under the measured whole-tree values. They
      // may only move up as tests land; a drop fails `test:coverage`.
      thresholds: {
        statements: 60,
        branches: 45,
        functions: 54,
        lines: 62,
      },
    },
  },
});
