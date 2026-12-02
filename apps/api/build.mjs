// Bundles the API (and @medstar/core) into dist/server.mjs + dist/migrate.mjs: one file each, runnable with plain `node`.
import { build } from "esbuild";

const common = {
  bundle: true, platform: "node", target: "node22", format: "esm", sourcemap: true, logLevel: "info",
  external: ["pg-native"],
  // CommonJS dependencies (pg, nodemailer) call require(); give the ESM bundle one.
  banner: { js: "import { createRequire as __cr } from 'module'; const require = __cr(import.meta.url);" },
};
await build({ ...common, entryPoints: ["src/index.ts"], outfile: "dist/server.mjs" });
await build({ ...common, entryPoints: ["src/migrate.ts"], outfile: "dist/migrate.mjs" });
