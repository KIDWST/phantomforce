import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const main = read("../app/js/main.js");
const planner = read("../app/js/planner.js");
const store = read("../app/js/store.js");
const brandops = read("../app/js/brandops.js");
const customization = read("../app/js/customization.js");
const css = read("../app/admin-next.css");
const packageJson = read("../package.json");

assert.match(main, /renderPlanner/u, "Planner renderer must be imported into the app shell.");
assert.match(main, /id:\s*"planner"[\s\S]*label:\s*"Planner"[\s\S]*ws:\s*"planner"/u, "Planner must be a top-level navigation item.");
assert.match(main, /planner:\s*\{\s*title:\s*"Work planner"[^\n]*render:\s*renderPlannerPage/u, "Planner must mount through its scoped first-class workspace wrapper.");
assert.match(main, /function renderPlannerPage\(body\)[\s\S]*renderPlanner\(body,[\s\S]*initialTaskFocus:[\s\S]*isTaskFocusCurrent:/u, "Planner wrapper must preserve exact durable-task focus and its current-scope fence.");
assert.match(planner, /mountWorkforceQueue\(view\.host,[\s\S]*tasksOnly: true[\s\S]*isActive: current/u, "Planner must reuse the scoped durable task desk rather than import local drafts.");
assert.match(main, /label: workspaceNavigationLabel\(n, MOBILE_LABEL_OVERRIDES\)/u, "Mobile navigation must derive the Planner label from the same route registry.");
assert.match(main, /id:\s*"memory"[^\n]*navZone:\s*"bottom"/u, "System utilities must stay in the lower sidebar group.");
assert.match(main, /bottomItems = items\.filter\(\(n\) => n\.navZone === "bottom"\)[\s\S]*bottomNav\.innerHTML = bottomItems\.map/u, "Desktop navigation must render system utilities in the dedicated lower-sidebar host.");
assert.match(customization, /\["planner",\s*"Planner"/u, "Planner must be registered in workspace customization modules.");
assert.match(customization, /STRUCTURAL_NAV_MODULES\.has\(item\.id\) \? \{ \.\.\.item, navZone: "bottom" \}/u, "Customization must preserve structural utility placement.");
assert.match(main, /Number\(left\.navZone === "bottom"\) - Number\(right\.navZone === "bottom"\)/u, "Customized navigation must keep utilities after primary workspaces.");

assert.match(planner, /visible\(store\.state\.agents \|\| \[\]\)\.filter/u, "Planner automation configuration must come from scoped saved records.");
assert.match(planner, /Configured automations[\s\S]*configuration is not proof of execution/u, "Saved automation configuration must not imply running work.");
assert.match(brandops, /jobs\.length[\s\S]*Jobs defined/u, "Automation setup must retain its actual job-definition overview.");
assert.match(planner, /data-open-ws="automation"/u, "Planner must keep the actual Automations workspace reachable.");

assert.match(planner, /PLANNER_ITEMS_KEY/u, "Planner must persist local plan blocks.");
assert.match(planner, /workspaceStorageGetItem\(PLANNER_ITEMS_KEY/u, "Planner items must load through workspace-isolated storage.");
assert.match(planner, /workspaceStorageSetItem\(PLANNER_ITEMS_KEY/u, "Planner items must save through workspace-isolated storage.");
assert.match(planner, /plannerSignals/u, "Planner must derive signals from live local app state.");
assert.match(planner, /aiPrepQueue/u, "Planner must generate an AI-style prep queue.");
assert.match(planner, /signals\.stockAutomations/u, "Planner must surface stock automation coverage.");
assert.match(store, /kind: "approval"[\s\S]*approvalRequired: true/u, "Saved recommendations must preserve owner approval gates.");
assert.match(planner, /No external action was sent\.|Do not send, publish, deploy, spend, delete, change credentials, or approve/u, "Preparation must preserve existing external-operation approval boundaries.");

assert.match(css, /\.planner-hero/u, "Planner hero must be styled.");
assert.match(css, /\.planner-auto-grid/u, "Planner automation bundle grid must be styled.");
assert.match(css, /\.planner-item-list/u, "Local planning drafts must retain their styled secondary list.");
assert.match(packageJson, /test:ordinary-tasks:browser[^\n]*test-workforce-tasks-browser\.mjs/u, "Registered task browser checks must cover the real Planner task desk.");
assert.match(packageJson, /test:autopilot-attention/u, "Registered attention checks must preserve actual repair and approval dispatch.");

console.log("AI Planner checks passed.");
