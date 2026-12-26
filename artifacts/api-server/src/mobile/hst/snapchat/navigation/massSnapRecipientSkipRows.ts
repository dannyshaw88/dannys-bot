type MassSnapRecipientSkipRowsSettings = {
  ignoreRowsEnabled?: boolean;
  ignoreRowsPerBatch?: number;
} | null | undefined;

export type MassSnapRecipientSkipRowsPlan = {
  enabled: boolean;
  initialTargetOrdinal: number;
  rowsPerBatch: number;
  extraRowsAfterFullBatch: number;
};

export function createMassSnapRecipientSkipRowsPlan(
  settings: MassSnapRecipientSkipRowsSettings,
): MassSnapRecipientSkipRowsPlan {
  const enabled = settings?.ignoreRowsEnabled === true;
  const rowsPerBatch = Math.max(
    200,
    Math.min(6_000, Math.trunc(settings?.ignoreRowsPerBatch ?? 210)),
  );
  return {
    enabled,
    initialTargetOrdinal: enabled ? rowsPerBatch : 0,
    rowsPerBatch: enabled ? rowsPerBatch : 200,
    extraRowsAfterFullBatch: enabled ? rowsPerBatch - 200 : 0,
  };
}
