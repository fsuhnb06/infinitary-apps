import { expect, test } from "vitest";
import { page } from "vitest/browser";
import { arrive, US, waitingOnEu } from "./mcpRefill";

/**
 * A card that refills the MCP form for another server while the first
 * server's sign-in still waits for the browser (INF-8837 problem 1): the
 * form showed the new server's fields under the old server's wait, with no
 * Connect, and Open the page again reopened the old server's page. The
 * replaced form's sign-in now ends, by the attempt that form started so no
 * later sign-in under the same name does, and the new form offers Connect.
 */

test("a card refilling the MCP form ends the earlier server's sign-in wait", async () => {
  const { bridge, attempt, form, settle, clear } = await waitingOnEu();
  expect(attempt).toEqual(expect.any(String));
  bridge.answer("inf:integrations:sign-in-cancel", () => {
    settle.add(new Error("The sign-in was cancelled."));
    return clear();
  });

  arrive(US);
  await expect.element(form.getByRole("button", { name: "Connect", exact: true })).toBeVisible();
  const fields = [
    ...document.querySelectorAll<HTMLInputElement>("[data-integration-mcp-form] input"),
  ];
  expect(fields.map((field) => field.value)).toEqual([US.name, US.runs]);
  expect(document.querySelector("[data-integration-mcp-signing-in]")).toBeNull();
  expect(bridge.requests("inf:integrations:sign-in-cancel")).toEqual([[{ attempt }]]);
  // The cancelled first sign-in's refusal belongs to the form it replaced.
  await expect.poll(() => page.getByText("The sign-in was cancelled.").elements()).toEqual([]);
});
