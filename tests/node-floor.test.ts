import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { nodeFloorRefusal } from "../scripts/node-floor.ts";

/**
 * A journey run under a Node older than `engines.node` in package.json stops
 * before any journey loads, naming the Node it needs and the one it has
 * (playwright.config.ts, docs/testing.md), rather than failing to load the
 * journeys that import the core with only a missing node:crypto export to
 * show for it. 22.23.3 stands for any older Node.
 */
const needed = (
  JSON.parse(readFileSync("package.json", "utf8")) as { engines: { node: string } }
).engines.node.replace(/^>=/, "");

test("a Node older than package.json's floor is refused, naming both", () => {
  expect(nodeFloorRefusal("22.23.3")).toBe(
    `This project needs Node ${needed} or newer (engines.node in package.json); this run has Node 22.23.3.`,
  );
});

test("the Node the checks run on passes", () => {
  expect(nodeFloorRefusal(process.versions.node)).toBeUndefined();
});
