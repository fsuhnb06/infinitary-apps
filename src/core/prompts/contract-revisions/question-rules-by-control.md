# A named control is a question on every card

INF-8777, the captain's ask after ⌘J and } did nothing on a plan card that carried its own drawing script: "is the proposed fix general enough? i don't want to keep playing whack a mole here".
The captain chose to decide every question rule by the control rather than the body's shape: a named control is a question on every card, and a preview's own settings stay unnamed controls that stage their values with `inf.stage`, or a hidden field.
This ends FI3-1002's "no row on a preview's controls" for named controls.

What a crewmate and the first mate are now told:

- The card authoring sentence on the Something else row drops its "Outside previews," opening, so the row ends every radio group, select and group of two or more checkboxes on every card.
  Marked list from `node scripts/served-sentences.ts`, crewmate and first mate alike:
  1. "Outside previews, end each radio group, select and group of two or more checkboxes with a Something else row ..." - kept: it now says the same rule without the exemption; the rest of the sentence is word for word.
- An answer task's playable preview passage (`readBy(["answer"], ...)`) opens with two sentences where it had one: the preview draws the thing with its own controls; its named controls are questions like any decision's, so its own controls stay unnamed and carry their settings in a hidden field or `inf.stage(name, value, apply)`.
  The rest of the passage is unchanged.

Home: the card authoring text (`src/core/prompts/cardContract.ts`), the Something else sentence for every author and the preview passage for an answer task's brief.
The host enforces the same rule in the card lint, which no longer returns early for a playable body.
The fixed context shrinks by two words.
