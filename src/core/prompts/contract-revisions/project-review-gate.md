# A project can be recorded as one whose merges need a review

INF-8759 piece 2, from the captain's answer to its plan: in a project whose merges need a person's review, the crew's pull request opens as a draft, and the captain's merge click marks it ready, asks the reviewers the host names, and merges once they approve.
`app_change project-settings` gains `reviewGate`: true records that the project's merges need a review, and false opens its pull requests ready again and keeps a reading from turning it back on.
The project's current state reads as `reviewGate` in its settings value.
The captain makes the same change with Settings → Projects' Merges need a review switch; the app records it on its own from the default branch's rule sets, or from the first of the project's pull requests its host reads as needing a review.
The words live in the project-settings action line, its one home; the fixed part grows by about 45 tokens by the app's count.
