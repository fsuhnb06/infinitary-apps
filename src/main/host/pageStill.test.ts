import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { type ProtocolState, screencast } from "./pageProtocol";
import { inputsBesideStill, screenshotOffStream } from "./pageStill";
import type { SessionSend } from "./taskBrowserFrames";
import type { ProtocolSend } from "./wheelScroll";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

// docs/task-browser.md, "Pictures for a small view": an input waits for a
// still at most a second, and a page stopped on a dialog never ends one.
it("sends a press and its release one second into a still that never ends, in order", async () => {
  const sent: unknown[] = [];
  const send: SessionSend = async <T>(_method: string, params?: Record<string, unknown>) => {
    sent.push(params?.type);
    return {} as T;
  };
  const state = {
    still: new Promise<void>(() => undefined),
    besideStill: new Set<Promise<void>>(),
  } as ProtocolState;
  const input = inputsBesideStill(send, state);
  const press = input("Input.dispatchMouseEvent", { type: "mousePressed" });
  const release = input("Input.dispatchMouseEvent", { type: "mouseReleased" });

  await vi.advanceTimersByTimeAsync(999);
  expect(sent).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  expect(sent).toEqual(["mousePressed", "mouseReleased"]);
  await Promise.all([press, release]);
});

// Outside issue #3714, with two screenshots of a watched page taken together:
// the first to end started the stream while the second still drew, and the
// watcher got the second's drawing as the page. Chrome 159 also left the page
// itself laid out as a whole-page screenshot when an element screenshot ran
// beside it, so they go one at a time.
it("takes two screenshots of a watched page one after the other, and starts its stream once both end", async () => {
  const sent: string[] = [];
  const send: ProtocolSend = async <T>(method: string) => {
    sent.push(method);
    return {} as T;
  };
  const state = {
    size: { width: 1280, height: 800 },
    watcher: () => undefined,
    besideStill: new Set<Promise<void>>(),
  } as unknown as ProtocolState;
  const after = { drawn: async () => undefined, stream: () => screencast(send, state) };
  const ends: (() => void)[] = [];
  const shot = () => new Promise<void>((resolve) => ends.push(resolve));
  const first = screenshotOffStream(send, state, after, shot);
  const second = screenshotOffStream(send, state, after, shot);
  await vi.advanceTimersByTimeAsync(0);
  expect(ends).toHaveLength(1);

  ends[0]?.();
  await first;
  await vi.advanceTimersByTimeAsync(0);
  expect(ends).toHaveLength(2);
  expect(sent).not.toContain("Page.startScreencast");
  ends[1]?.();
  await second;
  expect(sent.filter((method) => method === "Page.startScreencast")).toEqual([
    "Page.startScreencast",
  ]);
});

// docs/task-browser.md, "Installed browser engines": a screenshot whose wait for the one
// before runs out has already failed its caller, and one sent then would run
// beside the next still, so it takes nothing. A page stopped on a dialog never
// answers the first.
it("takes nothing for a screenshot whose wait for an unanswered one runs out, and starts the stream", async () => {
  const sent: string[] = [];
  const send: ProtocolSend = async <T>(method: string) => {
    sent.push(method);
    return {} as T;
  };
  const state = {
    size: { width: 1280, height: 800 },
    watcher: () => undefined,
    besideStill: new Set<Promise<void>>(),
  } as unknown as ProtocolState;
  const after = { drawn: async () => undefined, stream: () => screencast(send, state) };
  let shots = 0;
  const unanswered = () => {
    shots += 1;
    return new Promise<void>(() => undefined);
  };
  void screenshotOffStream(send, state, after, unanswered);
  const second = screenshotOffStream(send, state, after, unanswered);
  const failed = expect(second).rejects.toThrow("the screenshot before this one did not end");

  await vi.advanceTimersByTimeAsync(4_999);
  expect(sent).not.toContain("Page.startScreencast");
  await vi.advanceTimersByTimeAsync(1);
  expect(shots).toBe(1);
  await failed;
  expect(sent.filter((method) => method === "Page.startScreencast")).toEqual([
    "Page.startScreencast",
  ]);
});
