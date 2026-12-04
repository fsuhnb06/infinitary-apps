import { describe, expect, it } from "vitest";
import { type Route, stub } from "../../../../../tests/helpers/githubForgeStub";

/**
 * The GitHub forge's part in a project whose merges need a review
 * (docs/forge.md, "A project whose merges need a review"), against a local
 * stub of GitHub's API: the rule sets' reading, the review draft's opening,
 * and who marking the draft ready would ask.
 */

const PULL = {
  number: 23,
  html_url: "https://github.com/octo/meter/pull/23",
  title: "fix: correct meter",
  body: "Why",
  head: { sha: "feedbeef", ref: "fm/task-1" },
};

describe("GitHubForge in a project whose merges need a review", () => {
  // INF-8759 piece 2: before the click, the merge card names who marking the
  // crew's draft ready would ask, "or says no one would be asked
  // automatically"; unknown never reads as no one.
  describe("who marking a draft ready would ask", () => {
    const draft = {
      ...PULL,
      state: "open",
      draft: true,
      base: { ref: "main" },
      user: { login: "crew-bot" },
      mergeable: true,
      mergeable_state: "draft",
    };
    const codeOwners = "* @octo/maintainers\n/src/billing/ @alice @crew-bot\n";
    const contents =
      (text: string): Route =>
      () => ({
        json: { encoding: "base64", content: Buffer.from(text).toString("base64") },
      });
    const files: Route = () => ({
      json: [
        { filename: "src/billing/meter.ts" },
        { filename: "src/billing/rates.ts", previous_filename: "src/rates.ts" },
      ],
    });
    const asked = (routes: Record<string, Route>) =>
      stub({
        "GET /repos/octo/meter/pulls/23": () => ({ json: draft }),
        "POST /graphql": () => ({
          json: {
            data: {
              repository: {
                pullRequest: {
                  reviewDecision: "REVIEW_REQUIRED",
                  reviewRequests: { nodes: [] },
                  latestOpinionatedReviews: { nodes: [] },
                },
              },
            },
          },
        }),
        ...routes,
      });

    it("reads the code owners of its changed files on its base, leaving out its author", async () => {
      const { forge, seen } = await asked({
        "GET /repos/octo/meter/contents/CODEOWNERS": contents(codeOwners),
        "GET /repos/octo/meter/pulls/23/files": files,
      });
      const pull = await forge.pull(23);
      expect(pull.readiness).toBe("draft");
      expect(pull.review?.asks).toEqual([
        { name: "alice", codeOwner: true },
        { name: "octo/maintainers", team: true, codeOwner: true },
      ]);
      // GitHub's own order of places: .github/ first, then the top.
      expect(seen.map((call) => call.url).filter((url) => url.includes("/contents/"))).toEqual([
        "/repos/octo/meter/contents/.github/CODEOWNERS?ref=main",
        "/repos/octo/meter/contents/CODEOWNERS?ref=main",
      ]);
    });

    it("asks no one without a CODEOWNERS file, and is unknown when a read fails", async () => {
      const none = await asked({ "GET /repos/octo/meter/pulls/23/files": files });
      expect((await none.forge.pull(23)).review?.asks).toEqual([]);
      const failed = await asked({
        "GET /repos/octo/meter/contents/.github/CODEOWNERS": contents(codeOwners),
        "GET /repos/octo/meter/pulls/23/files": () => ({ status: 502, json: {} }),
      });
      const review = (await failed.forge.pull(23)).review;
      expect(review?.state).toBe("required");
      expect(review).not.toHaveProperty("asks");
    });
  });

  it("reads whether the branch's rule sets ask for a review before a merge", async () => {
    const rules = (json: unknown) =>
      stub({ "GET /repos/octo/meter/rules/branches/main": () => ({ json }) });
    const approval = await rules([
      { type: "deletion" },
      { type: "pull_request", parameters: { required_approving_review_count: 1 } },
    ]);
    expect(await approval.forge.reviewRequired("main")).toBe(true);
    const owners = await rules([
      {
        type: "pull_request",
        parameters: { required_approving_review_count: 0, require_code_owner_review: true },
      },
    ]);
    expect(await owners.forge.reviewRequired("main")).toBe(true);
    const noReview = await rules([
      { type: "pull_request", parameters: { required_approving_review_count: 0 } },
      { type: "required_status_checks" },
    ]);
    expect(await noReview.forge.reviewRequired("main")).toBe(false);
  });

  // The captain's answer on the review of INF-8763: a refused draft stops
  // "without opening ready or asking reviewers".
  it("opens nothing when the repository's plan refuses a review draft", async () => {
    const { forge, seen } = await stub({
      "GET /repos/octo/meter": () => ({ json: { default_branch: "main" } }),
      "POST /repos/octo/meter/pulls": () => ({
        status: 422,
        json: {
          message: "Validation Failed",
          errors: [
            {
              resource: "PullRequest",
              code: "custom",
              message: "Draft pull requests are not supported in this repository.",
            },
          ],
        },
      }),
    });
    await expect(
      forge.openChange({
        branch: "fm/task-1",
        title: "fix: correct meter",
        body: "Why",
        draft: true,
      }),
    ).rejects.toThrow(/422.*Nothing was written.*Draft pull requests are not supported/);
    expect(
      seen
        .filter((call) => call.method === "POST")
        .map((call) => (call.body as { draft?: boolean }).draft),
    ).toEqual([true]);
  });
});
