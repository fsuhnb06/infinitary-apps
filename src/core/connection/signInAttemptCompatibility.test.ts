import { type IntegrationsView, integrationsViewSchema } from "@shared/integrations";
import { expect, it } from "vitest";
import { z } from "zod";
import { connectClient } from "../../../tests/helpers/connectionClient";
import { home } from "../../../tests/helpers/connectionHome";
import type { CoreDispatch } from "../dispatcher";

// A browser sign-in's attempt (`integration-sign-in-attempts`, INF-8844's
// review): a view from before reads the integrations view's `signingIn`
// strictly, so it is never answered or pushed the attempt and reads the wait
// by its name and page as before; a view naming the change reads all three.
it("leaves a waiting sign-in's attempt out for a view without the change", async () => {
  const waiting: IntegrationsView = {
    integrations: [],
    addable: [{ kind: "mcp", name: "MCP server" }],
    signingIn: {
      name: "Acme EU",
      attempt: "3f1c9a52-7d4e-4b8a-9e0f-2a6b5c8d1e47",
      page: "https://eu.auth.acme.example/authorize?client_id=infinitary",
    },
  };
  const at = await home({
    dispatch: (async (channel) => {
      if (channel === "inf:integrations:list") return waiting;
      throw new Error("Unexpected request");
    }) as CoreDispatch,
  });
  const grant = await at.join();
  const older = await connectClient(grant, { changes: ["mcp-command-edit"] });
  const current = await connectClient(grant, {
    changes: ["mcp-command-edit", "integration-sign-in-attempts"],
  });
  const olderView = integrationsViewSchema.extend({
    signingIn: z.object({ name: z.string(), page: z.string() }).strict().optional(),
  });
  const { attempt: _attempt, ...namedOnly } = waiting.signingIn ?? { name: "", page: "" };
  const asOlder = { ...waiting, signingIn: namedOnly };
  expect(olderView.parse(await older.invoke("inf:integrations:list", []))).toEqual(asOlder);
  expect(await current.invoke("inf:integrations:list", [])).toEqual(waiting);
  at.events.emit("inf:integrations", waiting);
  const pushed = await older.push((push) => push.channel === "inf:integrations");
  expect(olderView.parse(pushed.payload)).toEqual(asOlder);
  expect((await current.push((push) => push.channel === "inf:integrations")).payload).toEqual(
    waiting,
  );
  await older.close();
  await current.close();
});
