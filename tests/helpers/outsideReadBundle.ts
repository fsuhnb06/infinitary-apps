import { resolve } from "node:path";
import { build } from "vite";
import { scratchDir } from "./scratchDirs";

/**
 * The helper process an outside read runs in
 * (src/core/outsideReads/outsideReadProcess.ts) built the way the app builds
 * it - one file, its imports inlined - so a test forks the real thing with
 * plain Node, as `bundleSetAside` does for the files command's process.
 */
export async function bundleOutsideRead(): Promise<string> {
  const root = resolve(__dirname, "../..");
  const outDir = scratchDir("infinitary-outside-read-");
  await build({
    configFile: false,
    logLevel: "silent",
    root,
    resolve: {
      alias: {
        "@core": resolve(root, "src/core"),
        "@shared": resolve(root, "src/shared"),
      },
    },
    ssr: { noExternal: true, target: "node" },
    build: {
      ssr: true,
      outDir,
      emptyOutDir: false,
      minify: false,
      target: "node24",
      rollupOptions: {
        input: { outsideReadProcess: resolve(root, "src/core/outsideReads/outsideReadProcess.ts") },
        output: { format: "es", entryFileNames: "[name].mjs" },
      },
    },
  });
  return resolve(outDir, "outsideReadProcess.mjs");
}
