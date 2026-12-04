import { formatNumber } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";

/**
 * The footer's queue line (inline decisions, contract 4.22), the same on
 * every card whatever its shape (INF-8777): how many required questions
 * still wait for an answer ("1 to answer"), or once none does, how many
 * questions are picked ("1 of 3 picked"), a preview's staged setting among
 * them; then how many questions the captain may skip are left to send their
 * Default (INF-4425, "2 defaults"); then how many answers differ from what
 * the card proposed, only when any do: "1 of 3 picked · 2 defaults · 1
 * changed". The frame counts reachable steps separately.
 */
export function answersLine(count: {
  answered: number;
  of: number;
  changed: number;
  unanswered?: number;
  defaults?: number;
}): string {
  const numbers = { answered: formatNumber(count.answered), total: formatNumber(count.of) };
  const unanswered = count.unanswered ?? 0;
  const defaults = count.defaults ?? 0;
  const counted =
    unanswered > 0 ? m.cardAnswersToAnswer({ count: unanswered }) : m.cardAnswersPicked(numbers);
  const withDefaults = defaults > 0 ? m.cardAnswersDefaults({ counted, count: defaults }) : counted;
  return count.changed > 0
    ? m.cardAnswersChanged({ counted: withDefaults, changed: formatNumber(count.changed) })
    : withDefaults;
}
