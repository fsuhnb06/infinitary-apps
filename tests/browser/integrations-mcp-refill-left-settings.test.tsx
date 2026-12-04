import { INTEGRATIONS_MCP_WORDS } from "@shared/integrations";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { useShellStore } from "../../src/renderer/src/app/store";
import { arrive, US, waitingOnEu } from "./mcpRefill";

/**
 * The person leaves Settings for the card stack and presses a card there
 * that refills the MCP form for another server (INF-8837 problem 1): the
 * tab that started the first server's sign-in is gone when the card
 * arrives, and that sign-in still ends, by its own attempt. A blank form
 * opened first names no server, so the earlier sign-in waits on until the
 * card's server replaces it.
 */

test("after Settings closed, a blank MCP form keeps the earlier wait and a card refilling it ends that wait", async () => {
  const { bridge, attempt, form, settle, clear } = await waitingOnEu();
  bridge.answer("inf:integrations:sign-in-cancel", () => {
    settle.add(new Error("The sign-in was cancelled."));
    return clear();
  });
  useShellStore.setState({ view: "home" });
  await expect.poll(() => document.querySelector("[data-integration-mcp-form]")).toBeNull();

  useShellStore.setState({ view: "settings", settingsSection: "integrations" });
  await userEvent.click(
    page.getByRole("button", { name: INTEGRATIONS_MCP_WORDS.title, exact: true }),
  );
  await expect.element(form.getByRole("button", { name: "Connect", exact: true })).toBeVisible();
  const blank = [
    ...document.querySelectorAll<HTMLInputElement>("[data-integration-mcp-form] input"),
  ];
  expect(blank.map((field) => field.value)).toEqual(["", ""]);
  expect(bridge.requests("inf:integrations:sign-in-cancel")).toEqual([]);

  arrive(US);
  await expect.element(form.getByRole("button", { name: "Connect", exact: true })).toBeVisible();
  const fields = [
    ...document.querySelectorAll<HTMLInputElement>("[data-integration-mcp-form] input"),
  ];
  expect(fields.map((field) => field.value)).toEqual([US.name, US.runs]);
  expect(bridge.requests("inf:integrations:sign-in-cancel")).toEqual([[{ attempt }]]);
  await expect.poll(() => document.querySelector("[data-integration-mcp-signing-in]")).toBeNull();
});
