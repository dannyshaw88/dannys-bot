import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const apiRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const workspaceRoot = path.resolve(apiRoot, "../..");
const read = (relativePath, root = apiRoot) => fs.readFile(path.join(root, relativePath), "utf8");

const [massSnap, context, route, storage, statsPage, dashboard, activityDetail] = await Promise.all([
  read("src/mobile/hst/snapchat/tools/massSnap.ts"),
  read("src/mobile/hst/snapchat/context.ts"),
  read("src/routes/mobile.ts"),
  read("src/storage.ts"),
  read("src/pages/StatsPage.tsx", path.join(workspaceRoot, "artifacts/dannys-bot")),
  read("src/pages/Dashboard.tsx", path.join(workspaceRoot, "artifacts/dannys-bot")),
  read("src/components/layout/ActivityDetailOverview.tsx", path.join(workspaceRoot, "artifacts/dannys-bot")),
]);

const massSnapMetricAt = massSnap.indexOf('context.onMetric?.("snapchat_mass_snaps")');
const completionGateAt = massSnap.indexOf(
  "if (!recipients.success || !recipients.terminalLabelReached)",
);
assert(completionGateAt >= 0 && massSnapMetricAt > completionGateAt,
  "Mass Snap statistics are emitted only after the full recipient list reaches (Me)/My AI");
assert(massSnapMetricAt < massSnap.indexOf('context.onLog(`Mass Snap: completed "${fileName}" through'),
  "the separate Mass Snap count is recorded before the completion log");
assert(context.includes('"snapchat_mass_snaps"'), "Snapchat tool context accepts the dedicated metric");
assert(route.includes("snapchatMassSnaps: 0"), "the Snapchat cycle initializes the dedicated counter");
assert(route.includes('snapchat_mass_snaps: "snapchatMassSnaps"'), "the cycle maps the metric into persistence");
assert(route.includes("Mass Snap${massSnaps === 1 ? \"\" : \"s\"} sent"), "Dashboard activity includes the Mass Snap count");
assert(storage.includes("snapchatMassSnaps?: number"), "mobile statistics storage accepts the metric");
assert(storage.includes("snapchat_mass_snaps`"), "daily, lifetime, and history rows use a dedicated key");
assert(statsPage.includes('key: "snapchat_mass_snaps", label: "Mass Snaps Sent"'), "Statistics defines a Mass Snaps Sent column");
assert(statsPage.includes("<UsersRound className=\"w-3 h-3\" />"), "Statistics uses the dedicated group icon");
assert(activityDetail.includes("Mass\\s+Snaps?\\s+sent") && activityDetail.includes("icon: UsersRound"),
  "Dashboard renders the dedicated icon beside Mass Snap activity");
assert(dashboard.includes("<ActivityDetailOverview"), "the activity metric renderer is used on Dashboard");

console.log("PASS: successful Mass Snaps flow into a dedicated Statistics metric and Dashboard icon.");
