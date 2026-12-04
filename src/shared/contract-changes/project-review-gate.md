Adds an optional `reviewGate` field to a project (`RepoView`): whether its merges need a person's review, on or off, with when and where that was found (its rule sets, a pull request, or the person's switch), and for a pull request the task and its number.
`inf:repos:configure` takes an optional `reviewGate`: true opens the crew's pull requests in that project as drafts that the merge click sends for review, and false opens them ready.
A home without the change sends no `reviewGate`, so a view shows the switch off, as that home opens pull requests ready.
A home without the change reads the patch strictly, so it refuses a view's `reviewGate` with its reason and changes nothing.
A view without the change ignores `reviewGate` and shows no switch for it.
