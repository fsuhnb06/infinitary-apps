import type { OutsideItem, OutsideOrder } from "./outsideOps";

/** What the helper process is told, and what it answers (./outsideReadProcess.ts). */
export type OutsideParentMessage = { type: "read"; order: OutsideOrder };
export type OutsideChildMessage =
  | { type: "item"; item: OutsideItem }
  | { type: "done" }
  | { type: "refused"; words: string }
  | { type: "failed"; message: string; code?: string };
