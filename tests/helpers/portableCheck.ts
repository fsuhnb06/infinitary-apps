import assert from "node:assert";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { makeRequest, memoryFileSystem, runTsc } from "@tsrs/wasm/core";

// One portable check of the source on standard input, as `runbookWords.ts` in a strict
// project; it prints the checker's output and exits with its status. The module's memory
// is grown past 2 GiB before the run, so its later allocations land above 2 GiB, as they
// do in this project's own cold check, without a check that large.
const module = new WebAssembly.Module(
  readFileSync(createRequire(import.meta.url).resolve("@tsrs/wasm/tsrs.wasm")),
);
const result = runTsc(
  module,
  makeRequest(["--pretty", "false"], { cwd: "/project" }),
  memoryFileSystem({
    "/project/tsconfig.json": JSON.stringify({
      compilerOptions: { strict: true, noEmit: true, types: [] },
      files: ["runbookWords.ts"],
    }),
    "/project/runbookWords.ts": readFileSync(0),
  }),
  {
    stdout: (chunk) => process.stdout.write(chunk),
    stderr: (chunk) => process.stderr.write(chunk),
    beforeRun: (memory) => {
      assert(memory instanceof WebAssembly.Memory);
      memory.grow((2 ** 31 - memory.buffer.byteLength) / 65_536);
    },
  },
);
process.exitCode = result.exitCode;
