import { BATCHED_PULL_REQUESTS_OFFER } from "@shared/runbooks";
import type { RepoRegistry } from "../workspace/repoRegistry";

/**
 * The projects still using an offer: batched pull requests stay offered while
 * one does (docs/runbooks.md, "Built-ins"). `repos` is read when asked,
 * because the runbooks are made before the registry.
 */
export function batchedOfferUsers(
  repos: () => Pick<RepoRegistry, "list">,
): (offer: string) => string[] {
  return (offer) =>
    offer === BATCHED_PULL_REQUESTS_OFFER
      ? repos()
          .list()
          .filter((repo) => repo.kind !== "personal" && repo.delivery === "queue-pr")
          .map((repo) => repo.name)
      : [];
}
