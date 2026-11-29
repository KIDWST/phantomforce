import { spawnSync } from "node:child_process";

const npmCommand = process.platform === "win32" ? (process.env.ComSpec || "cmd.exe") : "npm";
const checks = [
  "test:workspace-access",
  "test:workspace-directory",
  "test:workspace-directory:browser",
  "test:account-errors",
  "test:production-core-panel",
  "test:unified-app",
  "test:owner-console:browser",
  "test:account-access:browser",
  "test:print-intelligence",
  "test:smart-print:browser",
  "test:workspace-continuity",
  "test:workspace-continuity:browser",
  "test:business-workspaces:browser",
  "test:print-opportunity",
  "test:print-runs",
  "test:bambu-collector",
  "test:bambu-print-feed",
  "test:bambu-print-feed:browser",
  "test:print-decision-lab",
  "test:print-decision-lab:browser",
  "test:print-quotes",
  "test:print-quotes:browser",
  "test:bambu-monitor",
  "test:bambu-connections",
  "test:bambu-printer-setup:browser",
  "build",
  "test:workspace-contracts",
  "typecheck",
  "test:change-memory",
  "test:admin-master-audit",
  "test:admin-ui",
  "test:dashboard-chat",
  "test:command-surface",
  "test:graphite-theme",
  "test:phantombot-interstellar",
  "test:dropdown-readability",
  "test:automation-workspace",
  "test:autopilot-attention",
  "test:auth-boundaries",
  "test:admin-static-privacy",
  "test:admin-master-audit",
  "test:customer-plan-switching",
  "test:competitor-intelligence",
  "test:client-setup-audit",
  "test:workspace-site-builder",
  "test:organization-settings",
  "test:organization-record-isolation",
  "test:topbar-media",
  "test:workspace-mobile-integrity",
  "test:nexus-hardening",
  "test:product-grammar",
  "test:public-prospect-research",
  "test:crm-pipeline",
  "test:crm-growth-automation",
  "test:crm-lifecycle",
  "test:proposal-pipeline",
  "test:proposal-lifecycle",
  "test:finance-ledger",
  "test:occasionally-odd-inquiries",
  "test:chicagoshots-website",
  "test:chicagoshots-feedback",
  "test:commerce-order-lifecycle",
  "test:content-asset-storage",
  "test:media-generation-lifecycle",
  "test:content-publication-lifecycle",
  "test:social-publishing",
  "test:social-operations",
  "test:social-operations:browser",
  "test:social-accounts",
  "test:operations-inbox",
  "test:operations-inbox:browser",
  "test:google-connections",
  "test:native-gmail",
  "test:native-gmail:browser",
  "test:workspace-approvals",
  "test:work-graph",
  "test:email-delivery",
  "test:workforce-http",
  "test:workforce-heartbeat-ui",
  "test:agent-run-lifecycle",
  "test:managed-growth-report",
  "test:phantomplay",
  "test:phantomplay-engine",
  "test:phantomstore",
];

for (const check of checks) {
  console.log(`\n=== RELEASE CHECK: ${check} ===`);
  const args = process.platform === "win32"
    ? ["/d", "/s", "/c", `npm run ${check}`]
    : ["run", check];
  const result = spawnSync(npmCommand, args, {
    cwd: process.cwd(),
    env: process.env,
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    console.error(`\nRELEASE GATE FAILED: ${check}`);
    process.exit(result.status ?? 1);
  }
}

console.log(`\nRELEASE GATE PASSED: ${checks.length}/${checks.length} critical checks.`);
