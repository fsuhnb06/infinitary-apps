import { addColumn } from "./addColumn";
import type { AppDatabase } from "./db";

/**
 * Whether a project's merges need a person's review, from its rule sets, a
 * pull request read as needing one, or the person's switch (docs/forge.md,
 * "A project whose merges need a review"). Null on every existing row, which
 * keeps opening pull requests ready as before. `RepoRegistry` is the only
 * writer; no published view reads it. Dropping the column reverses it.
 */
export function addReviewGateColumn(db: AppDatabase): void {
  addColumn(db, "repos", "review_gate_json", "TEXT");
}
