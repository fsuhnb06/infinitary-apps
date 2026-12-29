# A Mac or Windows list in the language ledger

The branch check draws the language sweep's screens only on Linux (`checkedScreenPlatforms`,
`scripts/languageDebt.ts`),
so only a run on a Mac or a Windows PC measures the screen findings listed for those platforms in `scripts/languageSites.json`,
and their lists can lag behind a change the check already tracked on Linux.
A Mac or Windows group may add a finding the base lists on Linux for the same screen, as often as Linux lists it (`allowance`), since a fault the check already tracks is no new fault there.
Anything more is growth, a new screen keeps the rule for screens the base never drew (`docs/i18n.md`, "The checks"), and the Linux list keeps the rule that its findings only shrink.
