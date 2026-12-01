/**
 * Build the browser client bundle with esbuild.
 *
 * Emits `lib/client.js` in the harness's loader-handoff format: the bundle is
 * a CJS closure registered through
 * `window.__ModuleLoader__.load({ id, factory, meta })`, with platform modules
 * (react, the harness UI primitives) resolved at runtime by the loader's
 * module-table require instead of being inlined. The `meta` factory is a
 * build-time literal carrying the package's stylesheets, so the shell's
 * renderer installs them; this mirrors what the harness's tsdown preset
 * produces for its own client packages, while esbuild keeps the third-party
 * toolchain to one dependency.
 *
 * The client graph is policed by **runtime authority**, not by post-hoc string
 * matching on the artifact:
 *
 * 1. Platform modules stay external (`EXTERNALS` + loader-handoff stub).
 * 2. Harness packages may only externalize or inline what the harness's own
 *    purity rule allows (`bundlePurityPlugin`).
 * 3. This package's local sources may only enter the client graph when they
 *    are client-safe (`CLIENT_SAFE_LOCAL` in
 *    `scripts/client-graph-authority.mjs`, that regex is the sole authority:
 *    `src/client/**` plus the shared pure surfaces `contract`, `constants`,
 *    and `wire-schemas`).
 * 4. Host-only packages (`@deepseek-ai/schemastery`) are refused at resolve time;
 *    `zod` is externalized as a shared platform module.
 *
 * Gates 3–4 are re-checked against esbuild's metafile on every successful
 * build (one-shot and watch), so minify settings and path comments cannot
 * hide a host-owned module. The loader-handoff self-check runs on the same
 * `onEnd` path.
 *
 * Pass `--watch` to rebuild on change (the dev overlay's HMR picks the file
 * up); authority and handoff gates still run on every rebuild.
 * @module dsh-typst/scripts/build-client
 */

import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import * as esbuild from "esbuild";
import { transform as transformCss } from "lightningcss";
import {
  createClientAuthorityPlugin,
  isInlineSafeHarness,
} from "./client-graph-authority.mjs";

const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), "..");

// The package manifest is read once; the handoff id and the stamped version
// are faces of it, so they cannot drift from `package.json` independently.
const PLUGIN_MANIFEST = (() => {
  try {
    return JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  } catch (error) {
    throw new Error(
      `client build cannot read package.json: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
})();

/**
 * Plugin id stamped into the loader handoff. Derived from the npm package
 * name: the loader resolves the bundle by this id, so a rename here and a
 * rename in `package.json` are one edit, not two.
 */
const PLUGIN_ID = PLUGIN_MANIFEST.name;

/** The package version the bundle carries; `unknown` on an unreadable value. */
function buildVersionOf() {
  if (
    typeof PLUGIN_MANIFEST.version === "string" &&
    PLUGIN_MANIFEST.version !== ""
  ) {
    return PLUGIN_MANIFEST.version;
  }
  return "unknown";
}

/**
 * The commit short-id the bundle carries: an explicit env value (a local
 * `DSH_TYPST_COMMIT` override or CI's `GITHUB_SHA`) beats git; a git
 * failure degrades to `unknown` instead of failing the build.
 */
function buildCommitOf() {
  for (const name of ["DSH_TYPST_COMMIT", "GITHUB_SHA"]) {
    const value = process.env[name];
    if (value !== undefined && /^[A-Za-z0-9]{4,64}$/.test(value))
      return value.slice(0, 7);
  }
  try {
    const head = execFileSync("git", ["rev-parse", "--short", "HEAD"], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (/^[A-Za-z0-9]{4,64}$/.test(head)) return head;
  } catch {
    // Fall through: no git (a tarball checkout) must not fail the build.
  }
  return "unknown";
}

/** Platform modules the loader's module table answers; never bundled. The
 *  snapshot-store library (`@deepseek-ai/dsh-client-store`) shares the shell
 *  singleton via the module table (harness `packages/client/web/src/platform.ts`
 *  `PLATFORM_MODULES` + `seed.ts:getStaticModules`), so it stays external
 *  alongside react and the UI primitives instead of bundling zustand/immer.
 *  That harness list is this one's counterpart: anything in it that this bundle
 *  value-imports belongs here too, and `bundlePurityPlugin` below fails the
 *  build when a harness module slips into the artifact.
 *
 *  No PLATFORM_MODULES member can be silently inlined: `@deepseek-ai/cordis`,
 *  `ui-slots`, and `ui-dockkit` match the purity plugin's `@deepseek-ai/*`
 *  filter; `react-dom` is external because the tag filter's portal is a real
 *  value import (`createPortal`); and `@tanstack/react-virtual` (new on the
 *  platform table in dsh 0.2.1-alpha.4) is refused by the graph-authority
 *  metafile check until a real value import externalizes it here. Every
 *  external above resolves through the shell's one copy instead of a second
 *  copy bundled into the artifact. */
/**
 * Platform modules the loader's module table answers; never bundled. The
 * authoritative list is `@deepseek-ai/dsh-client-web`'s `PLATFORM_MODULES`
 * (the shell's `packages/client/web/src/platform.ts`); the unit test reads
 * the installed package's declaration and fails when this list drifts.
 */
export const CLIENT_EXTERNALS = [
  "react",
  "react/jsx-runtime",
  "react-dom",
  "react-dom/client",
  "@deepseek-ai/cordis",
  "zod",
  "@tanstack/react-virtual",
  "@deepseek-ai/dsh-client-store",
  "@deepseek-ai/dsh-client-ui-slots",
  "@deepseek-ai/dsh-client-ui-primitives",
  "@deepseek-ai/dsh-client-ui-dockkit",
];
const EXTERNALS = [
  ...CLIENT_EXTERNALS,
  ...CLIENT_EXTERNALS.filter((specifier) =>
    specifier.startsWith("@deepseek-ai/"),
  ).map((specifier) => `${specifier}/client`),
];

/**
 * Harness inline-safety lives in `client-graph-authority.mjs`
 * (`INLINE_SAFE` / `GENERATED_REMOTE` / `VENDORED_LIBRARY`), the counterpart of
 * `packages/client/tsdown.client.ts` at dsh-v0.2.3-alpha.3. The three patterns are
 * a verbatim copy of that file's constants: after a harness bump, diff the
 * upstream file and mirror the change here rather than editing from memory.
 * Packages the host half owns also live there: resolve-time and metafile
 * enforcement share one rule source with the unit tests.
 */

/** Metafile artifact markers that mean host schema materialization leaked in. */
const HOST_SCHEMA_ARTIFACT_MARKERS = [
  /\bnode_modules\/zod\b/,
  /\bnode_modules\/schemastery\b/,
];

/** Fails the build when a harness module reaches the artifact that may not be
 *  inlined: a second copy of a shell singleton (`ctx`, the store, the UI
 *  primitives) carries no loader identity, so it would silently split state
 *  across two instances. Reads the specifiers the graph actually resolves (the
 *  same unit the harness's own rule is written in), so a symlinked sibling
 *  checkout and a registry install are policed identically. */
const harnessPurityPlugin = {
  name: "harness-bundle-purity",
  setup(build) {
    const harnessSpecifiers = new Set();
    // Watch mode reuses one esbuild context; reset per build so a violation
    // fixed in a later rebuild stops failing the gate instead of lingering.
    build.onStart(() => {
      harnessSpecifiers.clear();
    });
    build.onResolve({ filter: /^@deepseek-ai\// }, (args) => {
      harnessSpecifiers.add(args.path);
      // Undefined defers to esbuild's own resolution, which applies `external`.
      return undefined;
    });
    build.onEnd((result) => {
      if (result.errors.length > 0) return;
      const offenders = [...harnessSpecifiers].filter(
        (specifier) =>
          !EXTERNALS.includes(specifier) && !isInlineSafeHarness(specifier),
      );
      if (offenders.length > 0) {
        return {
          errors: [
            {
              text:
                `client bundle reached harness modules it may neither externalize nor inline: ${offenders.join(", ")}` +
                " — add the package to EXTERNALS when the loader table serves it" +
                " (harness packages/client/web/src/platform.ts PLATFORM_MODULES)," +
                " or leave it type-only",
            },
          ],
        };
      }
      return undefined;
    });
  },
};

/**
 * Static platform modules this verification seeds into the loader's table.
 * The react family resolves to real modules because evaluating the bundle's
 * class components (the error boundaries) requires a real `React.Component`;
 * every `@deepseek-ai/*` external returns an empty stub. That is deliberately
 * narrower than the harness shell's own seed table, which answers harness
 * modules too: this local gate only needs class-component evaluability, and
 * the stub keeps the bundle's harness wiring out of the verified surface.
 * @returns mapping of external specifier to module entity.
 */
function platformModuleTable() {
  const table = {};
  for (const specifier of EXTERNALS) {
    if (!specifier.startsWith("@deepseek-ai/")) {
      try {
        table[specifier] = require(specifier);
      } catch {
        // A platform module the bundle does not value-import need not be
        // installed in this checkout; the shell supplies it at runtime.
        table[specifier] = {};
      }
    } else if (specifier === "@deepseek-ai/cordis") {
      table[specifier] = require(specifier);
    }
  }
  return table;
}

/**
 * Artifact + handoff verification. Runs on every successful build (including
 * watch) through the verify plugin below.
 * @returns void; throws on a failed handoff or host-schema artifact marker.
 */
export function verifyBundle(bundlePath = join(root, "lib/client.js")) {
  const source = readFileSync(bundlePath, "utf8");
  let handoff;
  const window = {
    __ModuleLoader__: {
      load: (value) => {
        handoff = value;
      },
    },
  };
  // The factory evaluation executes the graph's module top-levels. This
  // bundle carries pdf.js, whose top level references web globals the bare
  // sandbox lacks; seed the ones the top level touches (never the DOM).
  const sandbox = {
    window,
    TextDecoder,
    TextEncoder,
    atob,
    btoa,
    console,
    setTimeout,
    clearTimeout,
    queueMicrotask,
    crypto,
    fetch: () => Promise.reject(new Error("no fetch in build verification")),
  };
  vm.runInNewContext(source, vm.createContext(sandbox));
  if (handoff === undefined || handoff.id !== PLUGIN_ID) {
    throw new Error(`client bundle did not register the ${PLUGIN_ID} factory`);
  }
  if (typeof handoff.factory !== "function") {
    throw new Error("client bundle factory is not a function");
  }
  // The factory requires its externals from the loader's module table when it
  // runs; answering those with the shell's own seed entities and refusing
  // everything else proves the bundle's only runtime dependencies are the
  // platform modules the table answers.
  const platform = platformModuleTable();
  const exported = handoff.factory((specifier) => {
    if (EXTERNALS.includes(specifier)) return platform[specifier] ?? {};
    throw new Error(`bundle required non-external ${specifier} at load time`);
  });
  if (
    typeof exported?.apply !== "function" ||
    !Array.isArray(exported?.inject)
  ) {
    throw new Error("client bundle must export the apply/inject plugin face");
  }
  // The loader installs package styles from the registration's deferred meta
  // factory.
  if (handoff.meta !== undefined) {
    if (typeof handoff.meta !== "function") {
      throw new Error("client bundle meta is not a factory");
    }
    const meta = handoff.meta();
    if (meta === null || typeof meta !== "object") {
      throw new Error("client bundle meta factory did not return an object");
    }
    const stylesheets = meta.stylesheets;
    if (stylesheets === undefined) {
      throw new Error("client bundle meta carries no stylesheets");
    }
    for (const [path, sheet] of Object.entries(stylesheets)) {
      if (
        sheet === null ||
        typeof sheet !== "object" ||
        typeof sheet.text !== "function"
      ) {
        throw new Error(`client bundle stylesheet ${path} has no text factory`);
      }
      const text = sheet.text({ asset: (reference) => reference });
      if (typeof text !== "string") {
        throw new Error(`client bundle stylesheet ${path} is not a string`);
      }
    }
  }
  // Secondary artifact markers: the graph allowlist is the primary authority;
  // this catches host-schema runtime text that somehow shipped without a
  // graph-visible module edge (e.g. pasted zod code under src/client).
  for (const marker of HOST_SCHEMA_ARTIFACT_MARKERS) {
    if (marker.test(source)) {
      throw new Error(
        `client bundle carries host-schema marker ${String(marker)} — ` +
          "an inlined zod or schemastery copy would split schema identity " +
          "from the host; keep zod external (EXTERNALS / PLATFORM_MODULES) and " +
          "host schema factories in src/status-codec.ts",
      );
    }
  }
  console.log(
    `client bundle ok: ${bundlePath} (${source.length} bytes, ${EXTERNALS.join(", ")} external)`,
  );
}

/** The registration marker the build replaces with the materialized meta factory. */
const META_MARKER = 'meta: "__DSH_TYPST_META__"';

/** Inline `.module.css` files as scoped class maps and collect their text for
 *  the loader's `meta` registration. The harness's tsdown preset emits the
 *  same `meta: () => ({ stylesheets: { path: { text } } })` shape, and the
 *  shell's renderer installs those styles. */
function createCssModulesPlugin(styles) {
  return {
    name: "css-modules",
    setup(build) {
      build.onLoad({ filter: /\.module\.css$/ }, (args) => {
        const source = readFileSync(args.path, "utf8");
        const { code, exports: classMap } = transformCss({
          filename: args.path,
          code: Buffer.from(source),
          cssModules: true,
          minify: true,
        });
        const names = {};
        for (const [original, info] of Object.entries(classMap))
          names[original] = info.name;
        // Path-relative key: basename alone collides when two directories
        // ship the same module filename (e.g. `fields.module.css`).
        const key = relative(root, args.path).split("\\").join("/");
        styles.set(key, code.toString("utf8"));
        return {
          contents: `export default ${JSON.stringify(names)};`,
          loader: "js",
        };
      });
    },
  };
}

/** Replace the registration marker with the collected stylesheet metadata. */
function createClientMetaPlugin(styles) {
  return {
    name: "client-meta-registration",
    setup(build) {
      build.onEnd((result) => {
        if (result.errors.length > 0) return;
        const bundlePath = join(root, "lib/client.js");
        const source = readFileSync(bundlePath, "utf8");
        if (!source.includes(META_MARKER)) {
          return {
            errors: [
              { text: "client bundle is missing the meta registration marker" },
            ],
          };
        }
        const entries = [...styles]
          .map(
            ([path, css]) =>
              `${JSON.stringify(path)}: { text: (context) => ${JSON.stringify(css)} }`,
          )
          .join(", ");
        const replacement =
          styles.size === 0
            ? "meta: undefined"
            : `meta: () => ({ stylesheets: { ${entries} } })`;
        writeFileSync(bundlePath, source.replace(META_MARKER, replacement));
        return undefined;
      });
    },
  };
}

/** Virtualizes the pdf.js worker source as a string export: the harness's
 *  document preview imports `pdfjs-dist/build/pdf.worker.min.mjs?raw` under
 *  rolldown, and esbuild has no `?raw` loader, so the same specifier is
 *  served here — the runtime starts its Worker from a Blob URL of this
 *  source (scripts parity with `packages/client/ui-sidebar-documentpreview/
 *  tsdown.config.ts` at dsh-v0.2.3-alpha.3). */
const pdfWorkerSourcePlugin = {
  name: "pdf-worker-source",
  setup(build) {
    build.onResolve({ filter: /pdf\.worker\.min\.mjs\?raw$/ }, (args) => ({
      path: require.resolve(args.path.slice(0, -4)),
      namespace: "pdf-worker-source",
    }));
    build.onLoad({ filter: /.*/, namespace: "pdf-worker-source" }, (args) => {
      const path = args.path;
      const source = readFileSync(path, "utf8");
      return {
        contents: `export default ${JSON.stringify(source)};`,
        loader: "js",
        watchFiles: [path],
      };
    });
  },
};

/** Runs handoff verification on every successful build, including watch. */
const artifactVerifyPlugin = {
  name: "client-artifact-verify",
  setup(build) {
    build.onEnd((result) => {
      if (result.errors.length > 0) return;
      try {
        verifyBundle();
      } catch (error) {
        return {
          errors: [
            { text: error instanceof Error ? error.message : String(error) },
          ],
        };
      }
      return undefined;
    });
  },
};

/**
 * The esbuild plugin list the client graph always carries. Exported so tests
 * can drive the same authority rules against fixture graphs; `verify: false`
 * drops the artifact-verify plugin, whose default bundle path is the real
 * `lib/client.js` a fixture build must not be validated against.
 * @returns harness purity + client authority + CSS modules (+ artifact verify
 * unless `verify: false`).
 */
export function clientBuildPlugins({ verify = true } = {}) {
  const styles = new Map();
  return [
    harnessPurityPlugin,
    createClientAuthorityPlugin(),
    createCssModulesPlugin(styles),
    pdfWorkerSourcePlugin,
    createClientMetaPlugin(styles),
    ...(verify ? [artifactVerifyPlugin] : []),
  ];
}

/** Metafile inputs are required for the local-source allowlist re-check. */
const options = {
  entryPoints: [join(root, "src/client/index.ts")],
  // Every relative path in the graph and in the purity diagnostics is
  // resolved against the checkout, not the caller's cwd.
  absWorkingDir: root,
  plugins: clientBuildPlugins(),
  outfile: join(root, "lib/client.js"),
  bundle: true,
  metafile: true,
  format: "cjs",
  platform: "browser",
  target: "es2022",
  // The loader's module table answers react/jsx-runtime, so the automatic
  // runtime keeps JSX out of the bundle and avoids a classic-runtime React
  // global (dsh-at-file's build uses the same mode).
  jsx: "automatic",
  sourcemap: true,
  external: EXTERNALS,
  define: {
    "process.env.NODE_ENV": JSON.stringify(
      process.env.NODE_ENV ?? "production",
    ),
    // The external snapshot store's dependencies (zustand/immer) probe the
    // bundler mode exactly the way the harness tsdown preset substitutes
    // them: the bare `import.meta.env` truthiness probe AND the MODE key.
    "import.meta.env": JSON.stringify({
      MODE: process.env.NODE_ENV ?? "production",
    }),
    "import.meta.env.MODE": JSON.stringify(
      process.env.NODE_ENV ?? "production",
    ),
    __DSH_TYPST_VERSION__: JSON.stringify(buildVersionOf()),
    __DSH_TYPST_COMMIT__: JSON.stringify(buildCommitOf()),
  },
  // The loader executes the bundle as a classic script; the handoff is the
  // only global side effect, and the factory returns the CJS exports. The
  // module/exports pair is established inside the factory closure, before
  // esbuild's own CJS output assigns to it.
  banner: {
    js: `window.__ModuleLoader__.load({ id: ${JSON.stringify(PLUGIN_ID)}, factory: (require) => { var module = { exports: {} }; var exports = module.exports;`,
  },
  footer: {
    js: `return module.exports; }, ${META_MARKER} });`,
  },
};

/**
 * Build the browser client bundle, once or in watch mode.
 *
 * Exported so `scripts/build-prepare.mjs` (the source-install build) can emit
 * the same artifact without duplicating this configuration; running this file
 * directly keeps the one-shot/watch CLI behaviour. Authority and handoff
 * gates run on every successful rebuild through `artifactVerifyPlugin`.
 * @param watch - `true` keeps the esbuild context alive.
 * @returns resolves after the one-shot build, or once the watch session starts.
 */
export async function buildClientBundle({ watch = false } = {}) {
  if (watch) {
    const context = await esbuild.context(options);
    await context.watch();
    console.log(
      "watching src/client for client-graph authority + handoff gates…",
    );
    return;
  }
  await esbuild.build(options);
  // artifactVerifyPlugin already ran verifyBundle; a second call is intentional
  // only if the plugin was bypassed: keep the one-shot path honest by not
  // double-printing success. The plugin is the single verify path.
}

if (
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  await buildClientBundle({ watch: process.argv.includes("--watch") });
}
