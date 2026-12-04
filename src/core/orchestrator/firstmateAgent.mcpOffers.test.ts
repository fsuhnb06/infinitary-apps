import { describe, expect, it, vi } from "vitest";
import {
  fakeClockEachTest,
  notifyProse,
  setup,
  tick,
  toolsOf,
} from "../../../tests/helpers/firstmateHarness";
import { FIRSTMATE_RECIPIENT, InboxStore } from "../storage/inboxStore";
import type { TypedWake } from "./wakes";

// This file is not about the utility-QoS clamp, so what the product spawns
// runs at this run's own priority (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

fakeClockEachTest();

const VIEW = { integrations: [], addable: [{ kind: "mcp", name: "MCP server" }] };
const EU = { kind: "mcp", name: "Acme EU", runs: "https://eu.mcp.acme.example/mcp" };
const US = { kind: "mcp", name: "Acme US", runs: "https://us.mcp.acme.example/mcp" };
const REFUSED = /^This action stays with the captain in Settings\./;

/** A crewmate's report on t1 as the host relays it, with the captain's words it read where the crewmate said they were typed. */
function report(captainWords?: { text: string; at: number }): TypedWake {
  return {
    facts: {
      kind: "report",
      task: { id: "t1", title: "Find the Acme MCP address" },
      crewmate: "crewmate",
      excerpt: "The address is found.",
      filed: [],
      cards: [],
      ...(captainWords ? { captainWords } : {}),
    },
  } as unknown as TypedWake;
}

function world() {
  const harness = setup({
    seedTasks: [{ id: "t1", title: "Find the Acme MCP address", status: "idle" }],
  });
  harness.agent.bindAppDispatch(
    async (channel) => (channel === "inf:integrations:list" ? VIEW : true) as never,
  );
  const add = async (value: typeof EU) =>
    (
      await toolsOf(harness.specs)
        .get("app_change")
        ?.execute("add", { action: "integration-add", value, evidence: "give me the form" })
    )?.content[0]?.text ?? "";
  const titles = () => harness.supervisor.cards.snapshot().map((card) => card.title);
  const end = async () => {
    harness.session.emitTurnEnd("Done.");
    harness.session.resolveNextPrompt();
    await tick();
  };
  return { ...harness, add, titles, end };
}

/**
 * The four MCP sign-in and handover problems an outside report found
 * (INF-8837), problems 3 and 4: the first mate's add-server offers, driven
 * through the real agent over a scripted session.
 */
describe("the first mate's offer of an MCP server that signs in", () => {
  it("puts each server's offer on its own card, and revises it when asked again", async () => {
    const { agent, add, titles, end } = world();
    await agent.converse("add the Acme MCP server for both the EU and the US region");
    await add(EU);
    await add(US);
    await add(EU);
    expect(titles().sort()).toEqual(["Add Acme EU", "Add Acme US"]);
    await end();
  });

  it("offers it on a report passing on the captain's words the host read", async () => {
    const { agent, db, session, add, titles, end } = world();
    new InboxStore(db).enqueueWake(
      FIRSTMATE_RECIPIENT,
      report({ text: "give me the filled-in form for Acme EU", at: Date.now() }),
      "crewmate-report",
      "t1",
    );
    agent.pokeInbox();
    await tick();
    expect(session.prompts).toHaveLength(1);
    await add(EU);
    expect(titles()).toEqual(["Add Acme EU"]);
    await end();
  });

  it("still refuses it on a report that passes on no words of the captain's", async () => {
    const { agent, db, session, add, titles, end } = world();
    new InboxStore(db).enqueueWake(FIRSTMATE_RECIPIENT, report(), "crewmate-report", "t1");
    agent.pokeInbox();
    await tick();
    expect(session.prompts).toHaveLength(1);
    expect(await add(EU)).toMatch(REFUSED);
    expect(titles()).toEqual([]);
    await end();
  });

  it("offers it once the model reads the captain's message steered into a report's turn", async () => {
    const { agent, db, session, add, titles, end } = world();
    notifyProse(
      db,
      agent,
      "[fm-op] crewmate 1 reported on task t1: the address is found.",
      "crewmate-report",
      "t1",
    );
    await tick();
    expect(session.prompts).toHaveLength(1);
    expect(await add(EU)).toMatch(REFUSED);
    // The session queues the message while the model still works from the report alone.
    session.holdSteers();
    await agent.converse("give me the filled-in form for Acme EU");
    expect(session.steers).toHaveLength(1);
    expect(await add(EU)).toMatch(REFUSED);
    session.readSteers();
    await add(EU);
    expect(titles()).toEqual(["Add Acme EU"]);
    await end();
  });

  /**
   * Formal verification, a bounded check of the rule: an offer goes up only
   * once the turn holds the captain's own words the model has read - its
   * wake was theirs, or a report passing on words the host read, or a
   * message of theirs steered in and read. Every order of steering the
   * message in, the model reading it and the offer, up to four steps, on
   * each of the three wakes, runs on the real agent.
   */
  type Step = "steer" | "read" | "offer";
  const orders: Step[][] = [];
  const grow = (order: Step[]) => {
    if (order.at(-1) === "offer") orders.push(order);
    if (order.length === 4) return;
    for (const step of ["steer", "read", "offer"] as const) {
      // One message is steered in, and the model reads it only after it was.
      if (step === "steer" && order.includes("steer")) continue;
      if (step === "read" && (!order.includes("steer") || order.includes("read"))) continue;
      grow([...order, step]);
    }
  };
  grow([]);
  const wakes = ["captain", "report with words", "report without words"] as const;
  it.each(wakes.flatMap((wake) => orders.map((order) => [wake, order.join(", ")] as const)))(
    "on a %s wake, in the order %s, offers only after the captain's words were read",
    async (wake, order) => {
      const { agent, db, session, add, end } = world();
      if (wake === "captain") await agent.converse("set up Acme for the EU team");
      else {
        const words = { text: "give me the filled-in form for Acme EU", at: Date.now() };
        new InboxStore(db).enqueueWake(
          FIRSTMATE_RECIPIENT,
          wake === "report with words" ? report(words) : report(),
          "crewmate-report",
          "t1",
        );
        agent.pokeInbox();
        await tick();
      }
      expect(session.prompts).toHaveLength(1);
      session.holdSteers();
      let read = false;
      for (const step of order.split(", ")) {
        if (step === "steer") await agent.converse("give me the filled-in form for Acme EU");
        if (step === "read") {
          session.readSteers();
          read = true;
        }
        if (step === "offer") {
          const answer = await add(EU);
          if (wake !== "report without words" || read) expect(answer).not.toMatch(REFUSED);
          else expect(answer).toMatch(REFUSED);
        }
      }
      await end();
    },
  );
});
