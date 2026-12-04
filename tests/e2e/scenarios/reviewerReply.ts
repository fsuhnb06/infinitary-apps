import type { Scenario } from "../mockProvider";
import { answering, calledTool } from "../providerRequest";
import { GITHUB_CHANGE_PROMPT_MARKER } from "./githubChange";

/**
 * INF-8759 piece 2: "When the captain names a reviewer in a reply, the crew
 * requests that person's review on the pull request" (docs/forge.md, "A
 * project whose merges need a review"). The crewmate of the GitHub change
 * reads the captain's reply under its merge card, requests that reviewer's
 * review with its write tool, and answers in the thread.
 */
// e2e-typed-words: the captain's own reply that names a reviewer
export const REVIEWER_REPLY = "Please ask @bob to review it too";
export const REVIEWER_REPLY_ANSWER = "I asked @bob to review the pull request.";

/** The pull request the GitHub stand-in numbers first. */
export const FIRST_PULL = 100;

export const reviewerReply: Scenario =
  () =>
  ({ body, isFirstmate, wantsStream, latestUserTail }) => {
    if (isFirstmate || !wantsStream || !body.includes(GITHUB_CHANGE_PROMPT_MARKER))
      return undefined;
    if (!latestUserTail.includes(REVIEWER_REPLY)) return undefined;
    // The card the reply came under, as the wake names it.
    const card =
      [...latestUserTail.matchAll(/\((card-[\w-]+)\)\. This is the captain's message/g)].at(
        -1,
      )?.[1] ?? "";
    if (!calledTool(latestUserTail, "github_write"))
      return {
        calls: [
          {
            name: "github_write",
            args: {
              method: "POST",
              path: `/repos/octo/meterlab/pulls/${FIRST_PULL}/requested_reviewers`,
              body: JSON.stringify({ reviewers: ["bob"] }),
            },
          },
        ],
      };
    if (!calledTool(latestUserTail, "reply"))
      return {
        calls: [
          {
            name: "reply",
            args: { card_id: card, text: REVIEWER_REPLY_ANSWER, ...answering(latestUserTail) },
          },
        ],
      };
    return { text: REVIEWER_REPLY_ANSWER };
  };
