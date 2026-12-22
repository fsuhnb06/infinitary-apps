import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { nodeFloorRefusal } from "../scripts/node-floor.ts";

/**
 * A journey run on a Mac whose own Node is older than the project's says
 * which Node it needs (playwright.config.ts), where it used to fail to load
 * the device, home-move and Tailscale journeys with only a missing export
 * from node:crypto to show for it. 22.23.3 is the Node that Mac had.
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
