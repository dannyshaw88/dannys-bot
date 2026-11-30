export type SnapchatTrustScoreLabel = "WARMUP" | "SLOW" | "MODERATE" | "SUPER" | "GOD";

export function SnapchatTrustScoreLabelBadge({
  label,
  width = 114,
  height,
  testId,
}: {
  label: SnapchatTrustScoreLabel;
  width?: number;
  height?: number;
  testId: string;
}) {
  return (
    <div
      data-testid={testId}
      className="inline-flex shrink-0 items-center justify-center rounded-md border border-yellow-500 bg-yellow-300 px-2 text-center text-[11px] font-extrabold tracking-wide text-black"
      style={{ width, minWidth: width, height: height ?? "100%" }}
      title="Snapchat display-only label"
      aria-label={`Snapchat TrustScore label: ${label}`}
    >
      {label}
    </div>
  );
}
