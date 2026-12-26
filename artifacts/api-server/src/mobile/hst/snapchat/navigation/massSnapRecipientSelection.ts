import type { SnapchatContext } from "../context";
import type { MassSnapRecipientsResult } from "./massSnapRecipients";
import { selectMassSnapRecipientsOriginal } from "./massSnapRecipientsOriginal";
import { selectMassSnapRecipientsWithRowSkip } from "./massSnapRecipients";
import { createMassSnapRecipientSkipRowsPlan } from "./massSnapRecipientSkipRows";

export { scanMassSnapRecipientList } from "./massSnapRecipients";

export async function selectMassSnapRecipients(
  context: SnapchatContext,
): Promise<MassSnapRecipientsResult> {
  const plan = createMassSnapRecipientSkipRowsPlan(context.tools?.massSnap);
  if (!plan.enabled) {
    context.onLog(
      "Mass Snap: Skip recipient rows is OFF; using the original processed-recipient flow; initial target is row 1.",
    );
    return selectMassSnapRecipientsOriginal(context);
  }
  return selectMassSnapRecipientsWithRowSkip(context);
}
