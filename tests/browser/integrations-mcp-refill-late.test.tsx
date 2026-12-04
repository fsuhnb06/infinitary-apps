import { expect, test } from "vitest";
import { page } from "vitest/browser";
import { arrive, EMPTY, EU, EU_ROW, US, waitingOnEu } from "./mcpRefill";

/**
 * A card refilled the MCP form for another server, but the first server's
 * browser came back before the cancel reached its sign-in (INF-8837): the
 * first server is added, and the new form keeps its fields and its Connect.
 */

test("the replaced form's sign-in coming back leaves the new form open", async () => {
  const { bridge, form, settle, clear } = await waitingOnEu();
  // The first server's browser came back before the cancel reached it.
  bridge.answer("inf:integrations:sign-in-cancel", () => clear());

  arrive(US);
  await expect.element(form.getByRole("button", { name: "Connect", exact: true })).toBeVisible();
  const added = { ...EMPTY, integrations: [EU_ROW] };
  settle.add({ id: EU_ROW.id, view: added });
  bridge.push("inf:integrations", added);
  // The first server's row is drawn once its add came back.
  await expect.element(page.getByText(EU.name, { exact: true })).toBeVisible();
  const fields = [
    ...document.querySelectorAll<HTMLInputElement>("[data-integration-mcp-form] input"),
  ];
  expect(fields.map((field) => field.value)).toEqual([US.name, US.runs]);
  await expect.element(form.getByRole("button", { name: "Connect", exact: true })).toBeVisible();
});
