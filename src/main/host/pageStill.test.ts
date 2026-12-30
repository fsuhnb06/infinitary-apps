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

// A fault three reviews of this change named: of two screenshots of a watched
// page taken together, the first to end started the stream while the second
// still drew, and the watcher got the second's drawing as the page. Chrome 159
// also left the page itself laid out as a whole-page screenshot when an element
// screenshot ran beside it, so they go one at a time.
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
