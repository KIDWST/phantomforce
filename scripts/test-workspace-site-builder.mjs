import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
globalThis.window = { addEventListener: () => {} };

const { baseSiteDraft, extractStoreProducts, applyWebsitePrompt, SITE_TEMPLATES, applySiteTemplate, renderWebsitePreview } = await import("../app/js/workspaces.js?v=test-workspace-site-builder");
const { compareSiteVersion, websiteReadiness } = await import("../app/js/sitestudio.js?v=test-workspace-site-builder");

assert.ok(SITE_TEMPLATES.phantomforce, "site studio must ship with a PhantomForce public-site starter.");
assert.equal(SITE_TEMPLATES.termina, undefined, "the default website/store starter must not be the old Termina store.");

const starter = baseSiteDraft("PhantomForce");
assert.equal(applySiteTemplate(starter, "phantomforce"), true, "PhantomForce starter should apply.");
assert.equal(starter.title, "PhantomForce — private workspace", "starter should identify the private PhantomForce workspace.");
assert.equal(starter.design.brand, "PhantomForce", "starter should use the PhantomForce brand.");
assert.equal(starter.design.theme, "red", "private PhantomForce starter should use the accepted black and red theme.");
assert.equal(starter.design.cta, "Sign in to PhantomForce", "the private site should point to owner sign-in, not customer signup.");
assert.equal(starter.design.storeEnabled, false, "the private PhantomForce site must not enable storefront checkout by default.");
assert.equal(starter.store.enabled, false, "applying the private PhantomForce starter must leave checkout disabled.");
assert.equal(starter.catalog.length, 0, "the private PhantomForce starter must not create plans or setup products.");
assert.ok(!starter.sections.some((section) => /^(pricing|store|checkout)$/i.test(section)), "the private PhantomForce site must not advertise pricing or customer checkout.");
assert.match(starter.copy.faq, /my private command center/i, "the site should describe the owner-run purpose.");
assert.match(starter.copy.faq, /they do not need a PhantomForce account/i, "business clients should not be told to sign up for PhantomForce.");
const privatePreview = renderWebsitePreview(starter, starter.catalog);
assert.match(privatePreview, /Sign in to PhantomForce/, "the private preview should offer owner sign-in.");
assert.doesNotMatch(privatePreview, /site-cart-button|site-preview-products/, "the private preview must not show a cart or customer storefront.");
assert.equal(starter.design.existingUrl, "phantomforce.online", "starter should be anchored to phantomforce.online.");
assert.equal(starter.design.sourceKind, "phantomforce_public_source", "starter must identify the real public-site source instead of a generated mock.");
assert.deepEqual(starter.design.sourceFiles, ["/index.html", "/void.css", "/void.js"], "starter must point at the real public website source files.");
assert.ok(starter.sections.includes("ChicagoShots"), "the private site should explain the primary ChicagoShots workspace.");

const parsed = extractStoreProducts("Make a store and add setup sprint for $1,500 and include monthly care for $300/mo.");
assert.equal(parsed.length, 2, "valid one-time and monthly products should parse.");
assert.deepEqual(
  parsed.map((product) => [product.name, product.price, product.cadence]),
  [
    ["setup sprint", 1500, "one_time"],
    ["monthly care", 300, "monthly"],
  ],
  "product parser should clean command words and preserve cadence."
);

const malformed = extractStoreProducts("Make a store and add broken offer for $12,34 and include support at $1,25 per month.");
assert.equal(malformed.length, 0, "malformed comma prices must not become partial products.");

const site = baseSiteDraft("ChicagoShots");
site.sections = ["Hero", "Store", "Checkout"];
applyWebsitePrompt(site, "Make this a store with checkout and products.");
assert.equal(site.sections.filter((section) => /^(store|products)$/i.test(section)).length, 1, "store/product section should not duplicate.");
assert.equal(site.sections.filter((section) => /^checkout$/i.test(section)).length, 1, "checkout section should not duplicate.");
assert.equal(site.design.storeEnabled, true, "store prompts should enable the storefront.");

const chicagoShotsSite = baseSiteDraft("ChicagoShots");
const brief = "Build the ChicagoShots photo and video services website at chicagoshots.com for teams and events. Use a premium black and red design. Include Home, Services, How it works, Pricing, Store, About, FAQ, Contact, Privacy, Refunds, and Checkout. Add Game day coverage for $750, Season highlight package for $1,500, and monthly social recap for $300 per month. Include a cart, checkout, booking call to action, proof, mobile layout, and AI-assisted human-approved language.";
applyWebsitePrompt(chicagoShotsSite, brief);
assert.deepEqual(
  chicagoShotsSite.sections,
  ["Home", "Services", "How it works", "Pricing", "Store", "About", "FAQ", "Contact", "Privacy", "Refunds", "Checkout"],
  "natural-language section order must be preserved."
);
for (const expected of [
  ["Game day coverage", 750, "one_time"],
  ["Season highlight package", 1500, "one_time"],
  ["monthly social recap", 300, "monthly"],
]) {
  assert.ok(
    chicagoShotsSite.catalog.some((product) => product.name === expected[0] && product.price === expected[1] && product.cadence === expected[2]),
    `${expected[0]} should exist with the exact price and cadence.`
  );
}
assert.equal(chicagoShotsSite.design.cta, "Book a call", "booking intent should become the primary CTA.");
assert.equal(chicagoShotsSite.design.theme, "red", "the requested black and red site theme should be retained.");
assert.equal(chicagoShotsSite.store.checkoutMode, "test", "checkout must remain explicit test mode until payments are connected.");
assert.equal(chicagoShotsSite.store.paymentsConnected, false, "the builder must never imply a payment connection.");

chicagoShotsSite.history = [{
  at: new Date().toISOString(),
  label: "before headline",
  data: {
    title: chicagoShotsSite.title,
    kind: chicagoShotsSite.kind,
    sections: [...chicagoShotsSite.sections],
    design: { ...chicagoShotsSite.design, headline: "Old headline" },
    catalog: structuredClone(chicagoShotsSite.catalog),
    store: structuredClone(chicagoShotsSite.store),
    copy: {},
    domain: chicagoShotsSite.domain || "",
    url: chicagoShotsSite.url || "",
  },
}];
const versionDiff = compareSiteVersion(chicagoShotsSite, 0);
assert.ok(versionDiff.some((change) => change.label === "Headline"), "version compare must expose changed headline content.");
const ready = websiteReadiness(chicagoShotsSite, true);
assert.equal(ready.total, 7, "readiness must evaluate the complete launch checklist.");
assert.ok(ready.checks.some((check) => check.id === "history" && check.pass), "saved recovery points must count toward readiness.");

const siteStudioSource = readFileSync(new URL("../app/js/sitestudio.js", import.meta.url), "utf8");
const siteStudioCss = readFileSync(new URL("../app/phantom.css", import.meta.url), "utf8");
assert.ok(siteStudioSource.includes("AI Website Editor"), "public site editor should default to an AI visual editor, not source loading.");
assert.ok(siteStudioSource.includes("Easy edit") && siteStudioSource.includes("Code"), "code must remain available as the secondary editor mode.");
assert.ok(siteStudioSource.includes("data-ss-inspect-target") && siteStudioSource.includes("ss-inspector-list"), "AI side panel must expose edit targets without covering the live website.");
assert.equal(siteStudioSource.includes("ss-live-hotspots"), false, "live public preview must not render hotspot buttons over the website.");
assert.ok(siteStudioSource.includes("data-ss-hot-reload"), "live public preview must offer an explicit reload control.");
assert.ok(siteStudioSource.includes("data-ss-editor-toggle"), "live public preview must let owners collapse the AI side panel for full-width site interaction.");
assert.ok(siteStudioSource.includes("data-ss-live-frame"), "live public preview iframe must be targetable without overlay interference.");
assert.ok(siteStudioSource.includes("data-ss-ai-style"), "easy editor must offer AI style actions for selected regions.");
assert.ok(siteStudioSource.includes("data-ss-asset-preset"), "easy editor must offer Media Pool asset and quick-element actions.");
assert.ok(siteStudioSource.includes("workspaceStorageGetItem(CONTENT_ASSETS_KEY)"), "Site Studio should read real Media Pool assets from workspace storage.");
assert.ok(siteStudioSource.includes("data-ss-direct-form"), "selected website regions must support direct manual editing.");
assert.ok(siteStudioSource.includes("Preview before applying"), "AI website edits must show a proposal diff before mutation.");
assert.ok(siteStudioSource.includes("data-ss-compare"), "saved website versions must support comparison before restore.");
assert.ok(siteStudioSource.includes("Unconfigured settings") && siteStudioSource.includes("Ready to publish"), "Website Builder must expose compact launch readiness states.");
assert.equal(/<details class="ss-readiness"[^>]*open/u.test(siteStudioSource), false, "Launch readiness must not auto-expand over the website editor.");
assert.ok(siteStudioSource.includes("data-act=\"ss-connect-domain\""), "server-backed sites must expose domain connection.");
assert.ok(siteStudioSource.includes("data-act=\"ss-rollback-live\""), "verified deployments must expose rollback when a prior version exists.");
assert.equal(siteStudioSource.includes("Load current code"), false, "the old oversized load-code affordance should not return.");
assert.ok(siteStudioCss.includes(".ss-live-hotspots") && siteStudioCss.includes("pointer-events: none !important"), "legacy hotspot styles must stay disabled so live websites receive clicks.");
assert.ok(siteStudioCss.includes(".ss-public-source.is-editor-collapsed"), "public site preview must support full-width interaction by collapsing the AI panel.");
assert.ok(siteStudioCss.includes("@media (max-width: 1180px)"), "public site editor must stop squeezing the preview at browser zoom and smaller desktop widths.");
assert.ok(siteStudioCss.includes(".ss-site-editor-panel"), "AI website editor panel must be styled.");
assert.ok(siteStudioCss.includes(".ss-asset-bank"), "Media Pool and quick-element asset bank must be styled.");
assert.ok(siteStudioCss.includes(".ss-proposal-diff"), "proposal comparison must be styled.");
assert.ok(siteStudioCss.includes(".ss-readiness"), "launch readiness must be styled.");

console.log("Workspace site builder prompt parsing checks passed.");
