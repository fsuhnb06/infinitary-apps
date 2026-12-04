import type { ThisMac } from "@shared/devices";
import { expect, test } from "vitest";
import { arrive, US, waitingOnEu } from "./mcpRefill";

/**
 * This window controls a first mate on a home too old to know a sign-in's
 * attempt (INF-8844's review): such a home refuses a cancel that names one,
 * and one naming nothing would end whatever sign-in waits there. A card
 * refilling the MCP form sends no cancel, and the new form offers Connect;
 * the earlier server's sign-in goes on waiting for its browser.
 */
const OLDER_HOME: ThisMac = {
  role: "view",
  name: "Mac mini",
  address: "192.168.1.20",
  joinedAt: Date.now() - 3_600_000,
  contact: "in-reach",
  readOnly: null,
  heardAt: Date.now(),
  caughtUp: 0,
};

test("a card refilling the MCP form for an older home sends no cancel", async () => {
  const { bridge, attempt, form } = await waitingOnEu(OLDER_HOME);
  expect(attempt).toBeUndefined();

  arrive(US);
  await expect.element(form.getByRole("button", { name: "Connect", exact: true })).toBeVisible();
  const fields = [
    ...document.querySelectorAll<HTMLInputElement>("[data-integration-mcp-form] input"),
  ];
  expect(fields.map((field) => field.value)).toEqual([US.name, US.runs]);
  expect(document.querySelector("[data-integration-mcp-signing-in]")).toBeNull();
  expect(bridge.requests("inf:integrations:sign-in-cancel")).toEqual([]);
});
