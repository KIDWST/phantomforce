import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const analytics = read("../app/js/analytics-hub.js");
const main = read("../app/js/main.js");
const commandOs = read("../app/js/command-os.js");
const index = read("../app/index.html");
const css = read("../app/command-os.css");

assert.match(main, /shell\.dataset\.activeNav = activeNav/u, "Main navigation must publish its canonical active route.");
assert.match(main, /document\.documentElement\.dataset\.activeNav = activeNav/u, "The active route must be available to global navigation surfaces.");
assert.match(main, /Media library[\s\S]*Content queue[\s\S]*Social channels[\s\S]*label: "Relationships"[\s\S]*open leads · not booked revenue[\s\S]*open: "leads"/u, "The home brief must lead from media and social into real relationships without claiming booked revenue.");
assert.match(main, /const cards = \[interactionsCard\(\), contentMomentumCard\(\), opportunityCard\(\), followUpsCard\(\)\]/u, "The home signal deck must prioritize social and content performance.");
assert.doesNotMatch(main, /const cards = \[[^\n]*securityCard\(\)/u, "Security diagnostics must not displace marketing signals on the home deck.");
assert.match(index, /data-dashboard-brief-title[\s\S]*Checking this organization's real work[\s\S]*data-dashboard-brief-metrics[\s\S]*data-workforce-heartbeat[\s\S]*PhantomBot[\s\S]*Activity &amp; work in motion/u, "The current workspace brief must wait for real records and keep deeper activity available.");
assert.match(commandOs, /marketingInventory\(\)[\s\S]*setNode\([\s\S]*"revenue",[\s\S]*marketing\.assets[\s\S]*setNode\("clients", marketing\.drafts/u, "The growth map must be driven by real media and content inventory.");
assert.doesNotMatch(commandOs, /account\?\.profileUrl\s*\|\|\s*account\?\.handle/u, "A saved social profile must not be counted as a live provider connection.");
assert.match(commandOs, /dataset\.activeNav[\s\S]*?side-nav/u, "Command OS must prefer canonical route state over the legacy side-nav fallback.");

const socialCountSource = main.match(/^function connectedSocialCount\(\) \{[\s\S]*?^\}/mu)?.[0];
const interactionsSource = main.match(/^function interactionsCard\(\) \{[\s\S]*?^\}/mu)?.[0];
assert.ok(socialCountSource && interactionsSource, "The dashboard must retain its social engagement card and workspace account count.");
let profileId = "client-chicagoshots";
let accounts = {
  facebook: { officialConnectState: "connected" },
  instagram: { officialConnectState: "limited_permissions" },
  youtube: { connectMode: "live-api" },
  linkedin: { officialConnectState: "disconnected", connectMode: "oauth-connected", hermesProof: true },
  tiktok: { hermesProof: true },
  x: { profileUrl: "https://example.test/fixture" },
};
const storageReads = [];
const { interactionsCard } = runInNewContext(`${socialCountSource}\n${interactionsSource}\n({ interactionsCard })`, {
  activeBusinessProfile: () => ({ id: profileId }),
  workspaceStorageGetItem: (key) => {
    storageReads.push(key);
    return JSON.stringify(accounts);
  },
});

const chicagoShotsCard = interactionsCard();
assert.equal(chicagoShotsCard.open, "analytics");
assert.match(chicagoShotsCard.detail, /Metricool/u, "ChicagoShots engagement points to its Metricool reports.");
assert.deepEqual(storageReads, [], "ChicagoShots engagement does not infer a provider status from cached native accounts.");

profileId = "phantomforce";
assert.equal(interactionsCard().value, "3 saved accounts", "A stale connection mode, profile link, or legacy proof cannot inflate the saved native account count.");
assert.deepEqual(storageReads, ["pf.social.accounts.v1"], "Native account metadata remains scoped to the active workspace.");
accounts = {};
const noSavedAccounts = interactionsCard();
assert.equal(noSavedAccounts.open, "analytics");
assert.equal(noSavedAccounts.value, "Open Analytics", "Missing cached account entries must not imply a provider is disconnected.");

assert.doesNotMatch(analytics, /Signal map|domainSignalMap/u, "Decorative signal maps must not be the analytics default.");
assert.match(analytics, /\{ id: "social", label: "Social Media" \}[\s\S]*\{ id: "games", label: "Game Analytics" \}/u, "Social media must be the first analytics domain while game analytics stays available in the dropdown.");
assert.match(analytics, /return ids\.has\("social"\) \? "social"/u, "Analytics defaults to social media in workspaces without the Metricool source.");
assert.match(analytics, /Media &amp; marketing[\s\S]*Social analytics first/u, "The analytics shell must communicate the marketing-first hierarchy.");
assert.match(analytics, /<option value="overview" selected>Overview<\/option>/u, "Analytics must open on a useful overview.");
assert.match(analytics, /<option value="trend">Trend<\/option>/u, "Analytics must expose historical trends.");
assert.match(analytics, /<option value="compare">Breakdown<\/option>/u, "Analytics must expose ranked breakdowns.");
assert.match(analytics, /function domainLineChart/u, "Analytics must render a real time-series chart.");
assert.match(analytics, /function domainFunnel/u, "Analytics must render conversion funnels.");
assert.match(analytics, /function datedBuckets/u, "Dated records must be bucketed into the selected range.");
assert.match(analytics, /data-an-point/u, "Chart points must be keyboard and pointer inspectable.");
assert.match(analytics, /wireAnalyticsInteractions/u, "Charts must update a visible readout on interaction.");
assert.match(analytics, /No daily history is inferred from totals/u, "Aggregate counters must not be presented as invented history.");
assert.match(analytics, /Historical store events are not connected/u, "Missing event instrumentation must have an explicit empty state.");
assert.match(analytics, /renderCompetitorIntelligence\(root, \{ embedded: true \}\)/u, "Competitor intelligence must remain integrated.");
assert.match(analytics, /renderSocialAnalytics\(root/u, "Official audience analytics must remain integrated.");

assert.match(css, /\.an-visual-grid\.has-secondary/u, "Analytics must support a responsive primary and secondary visualization layout.");
assert.match(css, /\.an-line-chart svg/u, "Time-series SVGs must scale with their container.");
assert.match(css, /\.an-rank-row:hover,[\s\S]*?\.an-rank-row:focus-visible/u, "Ranked data must expose visible interactive states.");
assert.match(css, /@media \(max-width: 620px\)[\s\S]*?\.an-rank-row/u, "Analytics must have a compact mobile layout.");

console.log("Analytics hub route, visualization, and data-honesty checks passed.");
