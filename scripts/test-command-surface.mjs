import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const main = readFileSync(new URL("../app/js/main.js", import.meta.url), "utf8");
const index = readFileSync(new URL("../app/index.html", import.meta.url), "utf8");
const css = readFileSync(new URL("../app/phantom.css", import.meta.url), "utf8");
const command = readFileSync(new URL("../app/js/command.js", import.meta.url), "utf8");
const commandOsCss = readFileSync(new URL("../app/command-os.css", import.meta.url), "utf8");
const commandOs = readFileSync(new URL("../app/js/command-os.js", import.meta.url), "utf8");
const creatorStudioCss = readFileSync(new URL("../app/creator-studio.css", import.meta.url), "utf8");
const mediaLab = readFileSync(new URL("../app/js/medialab.js", import.meta.url), "utf8");
const contentHub = readFileSync(new URL("../app/js/contenthub.js", import.meta.url), "utf8");
const phantomAi = readFileSync(new URL("../app/js/phantomai.js", import.meta.url), "utf8");
const settings = readFileSync(new URL("../app/js/settings.js", import.meta.url), "utf8");
const pageWorker = readFileSync(new URL("../app/js/pageworker.js", import.meta.url), "utf8");
const flowMap = readFileSync(new URL("../app/js/flowmap.js", import.meta.url), "utf8");
const productionCore = readFileSync(new URL("../app/js/production-core.js", import.meta.url), "utf8");
const workspaces = readFileSync(new URL("../app/js/workspaces.js", import.meta.url), "utf8");
const staticServer = readFileSync(new URL("../ops/admin-live/admin-static-server.mjs", import.meta.url), "utf8");
const count = (source, pattern) => source.match(pattern)?.length || 0;

// Full chat (log + composer) moved off the dashboard into its own PhantomBot
// tab (app/js/phantomai.js, the "phantomai" workspace, reachable from the
// sidebar and the command rail). The dashboard does not mount a decorative pet,
// composer, or log that competes with the PhantomBot tab. An earlier pass
// reused the old full companion.js chat-header widget (mountCompanion) here
// under a "hero2-phantompet" CSS class, which read as an embedded chatbot
// with no chat body under it — that regression is what this assertion now
// guards against explicitly.
assert.doesNotMatch(index, /phantompet-presence|data-phantompet-canvas/u, "Dashboard must not mount a second PhantomPet renderer.");
assert.doesNotMatch(main, /mountBuddy|buddyReact|\.\/buddy\.js|data-buddy/u, "The platform shell must not mount or reactivate the removed Phantom pet.");
assert.doesNotMatch(settings, /renderCompanionTab|data-companion-|companion-preferences|id: "companion"/u, "Settings must not expose controls for the removed Phantom pet.");
assert.doesNotMatch(`${css}\n${commandOsCss}`, /\.buddy(?:\b|-)|data-buddy|buddy(?:Vanish|Pop|MobilePop)/u, "Removed pet styling must not reserve space or overlay the platform.");
assert.doesNotMatch(index, /data-chatbox/u, "Dashboard must not re-embed companion.js's mountCompanion chat-header widget.");
assert.equal(count(index, /data-command-form/gu), 0, "Dashboard must not re-embed a command composer; PhantomBot is its own tab now.");
assert.equal(count(index, /data-chat-log/gu), 0, "Dashboard must not re-embed a chat log; PhantomBot is its own tab now.");
assert.match(main, /class="phantomai phantombot-os" data-phantombot-os/u, "PhantomBot must render as its own AI operating-system shell.");
assert.match(main, /renderMediaStudio\(target, opts\)/u, "Media Lab must mount the complete creator studio instead of a provider-status placeholder.");
assert.match(main, /renderContentHub\(body, mediaOpts\(\)\)/u, "Content Hub must mount the complete publishing workspace.");
assert.doesNotMatch(main, /Creator workbench is mounted/u, "Media Lab must not regress to the stripped provider summary.");
assert.match(main, /id: "media",\s+label: "Media Lab"/u, "Media Lab remains directly reachable through the single customized navigation registry.");
assert.match(main, /id: "phantomplay", label: "PhantomPlay"[\s\S]*navZone: "bottom"[\s\S]*quiet: true/u, "PhantomPlay must remain directly reachable from the quiet utility navigation.");
assert.match(main, /id: "automation", label: "Automations"[\s\S]*navZone: "bottom"/u, "Automations must remain directly reachable from the quiet utility navigation.");
assert.doesNotMatch(index.match(/<nav class="os-primary-nav"[\s\S]*?<\/nav>/u)?.[0] || "", /data-nav-id="(?:phantomplay|automation)"/u, "PhantomPlay and Automations must not displace daily owner jobs in the primary rail.");
assert.match(main, /id: "planner",\s+label: "Planner"[\s\S]*navZone: "bottom"/u, "Planner must remain directly reachable from the quiet utility navigation.");
assert.match(mediaLab, /\["generate", "Create"\][\s\S]*\["pending", "Pending"\][\s\S]*\["library", "Media Pool"\][\s\S]*\["edit", "Edit"\]/u, "Media Lab must retain Create, Pending, Media Pool, and Edit.");
assert.match(mediaLab, /mountVideoEditor/u, "Media Lab Edit must retain the PhantomCut video editor.");
assert.match(mediaLab, /\["image", "video"\]\.includes\(intent\.type\)/u, "PhantomCut handoff must accept generated images and videos.");
assert.match(contentHub, /\["ideas", "Ideas"(?:, [^\]]+)?\][\s\S]*\["drafts", "Drafts"(?:, [^\]]+)?\][\s\S]*\["publish", "Publish"(?:, [^\]]+)?\][\s\S]*\["calendar", "Planner"(?:, [^\]]+)?\]/u, "Content Hub must retain Ideas, Drafts, Publish, and Planner.");
assert.match(phantomAi, /data-phantombot-edit-media/u, "Generated PhantomBot media must expose Edit in PhantomCut.");
assert.match(phantomAi, /pf\.contenthub\.openAsset\.v1/u, "PhantomBot media must retain the handoff into Content Hub publishing.");
assert.match(creatorStudioCss, /\.ml-choose-card/u, "Restored PhantomCut controls must retain their creator-studio presentation.");
assert.match(main, /data-phantombot-taskrail[\s\S]*data-phantombot-task-list/u, "PhantomBot must include a dedicated task rail and persistent task list.");
assert.match(main, /data-phantombot-new-task/u, "PhantomBot must provide an explicit new-task action.");
assert.match(main, /<textarea class="phantomai-chat-input" data-phantomai-chat-input/u, "PhantomBot must use a multiline composer instead of a single-line search-style input.");
assert.doesNotMatch(main, /data-phantomai-chat-input type="text"/u, "PhantomBot must not regress to a single-line text field.");
assert.match(phantomAi, /const TASKS_KEY = "pf\.phantombot\.tasks\.v1"/u, "PhantomBot tasks must have a stable workspace persistence key.");
assert.match(phantomAi, /workspaceStorageGetItem\(TASKS_KEY,[\s\S]*workspaceStorageSetItem\(TASKS_KEY/u, "PhantomBot must load and save its task history through workspace-scoped storage.");
assert.match(phantomAi, /taskState\.tasks[\s\S]*activeId/u, "PhantomBot must track multiple tasks and one active task.");
assert.match(phantomAi, /tool_intent\|engineering_plan/u, "The operator timeline must hide both governed machine-intent formats from the user-facing progress stream.");
assert.match(phantomAi, /say:\s*message\.say,[\s\S]*pending:\s*!!message\.pending,[\s\S]*error:\s*!!message\.error/u, "In-flight replies must remain pending in storage until a real reload converts them into interrupted recovery state.");
assert.match(phantomAi, /mountPhantomAI\(root, options = \{\}\)[\s\S]*loadTaskState\(false\)/u, "Shell remounts with optional task navigation must preserve an active in-memory request instead of reloading its recovery snapshot.");
const composerLifecycle = phantomAi.slice(phantomAi.indexOf("const submitPrompt = async"), phantomAi.indexOf('log.addEventListener("scroll"', phantomAi.indexOf("const submitPrompt = async")));
assert.match(composerLifecycle, /const requestIsCurrent = capturePhantomRequestScope\(\)[\s\S]*await buildPromptIntegrityEnvelope[\s\S]*if \(!requestIsCurrent\(\) \|\| runningRequest\?\.id !== requestId\) return/u, "Composer work must capture the original workspace/sign-in scope before asynchronous preparation and recheck it before dispatch.");
assert.match(composerLifecycle, /finally \{\s*const ownsRequest = runningRequest\?\.id === requestId;\s*if \(ownsRequest\) runningRequest = null;\s*if \(!requestIsCurrent\(\) \|\| !ownsRequest\) return;[\s\S]*persistTaskState\(\);[\s\S]*if \(taskState\.activeId === task\.id\) paint\(true\)/u, "Only the owning request in its original scope may persist and repaint the completed conversation; an older result cannot clear a newer request.");
assert.match(phantomAi, /event\.key === "Enter" && !event\.shiftKey && !event\.isComposing/u, "Enter must send while Shift+Enter remains available for a newline.");
assert.match(phantomAi, /Math\.min\(Math\.max\(input\.scrollHeight, 28\), 168\)/u, "The multiline composer must grow with its content while remaining bounded.");
assert.match(phantomAi, /data-phantombot-jump/u, "Long task conversations must provide a jump-to-latest control.");
assert.match(phantomAi, /event\.key\.toLowerCase\(\) === "n"/u, "PhantomBot must support the Ctrl/Cmd+N new-task shortcut.");
assert.match(main, /data-phantomai-tab="automations"[\s\S]*data-phantombot-automations-mount/u, "PhantomBot must own the Automations control-plane tab.");
assert.match(main, /import \{ activatePhantomAiTab, mountPhantomAI, queuePhantomAiPrompt \} from "\.\/phantomai\.js/u, "The Automations route must import its tab activator instead of throwing after navigation.");
assert.match(phantomAi, /const TABS = \["chat", "automations", "media", "memory", "activity"\]/u, "PhantomBot tab routing must include Automations.");
assert.match(phantomAi, /renderAutomation\(mount\)/u, "PhantomBot must mount the real automation workspace rather than a duplicate mock.");
assert.match(main, /\{ id: "automation",\s+label: "Automations"[\s\S]*navZone: "bottom"/u, "Automations must remain a quiet system destination while PhantomBot keeps its embedded control-plane tab.");
assert.match(phantomAi, /usage limit\|quota\|rate limit\|too many requests\|429\|subscription limit[\s\S]*data-phantombot-chatgpt-account/u, "PhantomBot usage-limit errors must offer a ChatGPT account-switch action.");
assert.match(phantomAi, /data-phantombot-chatgpt-account[\s\S]*pf\.settings\.tab\.v1[\s\S]*bridge/u, "The PhantomBot account-switch action must open ChatGPT Bridge settings.");
assert.match(pageWorker, /const SKIP_PAGES = new Set\(\[[\s\S]*"phantomai"[\s\S]*\]\);/u, "PhantomBot must skip the generic page-intelligence prompt because chat is the native primary surface.");
assert.doesNotMatch(index, /data-chatbox-toggle/u, "Phantom Console minimize belongs inside the rendered header, not stranded in static markup.");
assert.match(index, /data-dashboard-brief-title/u, "Dashboard must keep a data-backed business brief.");
assert.match(index, /data-dashboard-brief-status/u, "Dashboard must explain the real organization state.");
assert.match(index, /data-dashboard-brief-metrics/u, "Dashboard must keep its compact real-data snapshot.");
assert.doesNotMatch(index, /os-earth-horizon|os-gravity-beams|data-phantom-3d|class="hero2-stage"/u, "The overview cannot bring back the decorative space stage.");
assert.match(index, /<details class="dashboard-activity">[\s\S]*Activity &amp; work in motion[\s\S]*data-plan[\s\S]*data-queue/u, "Optional context must remain accessible in one expandable region.");
assert.doesNotMatch(commandOs, /label\.textContent = agents\.length \? "Working"/u, "Configured missions cannot masquerade as live execution.");
assert.match(index, /data-nav-bottom/u, "Desktop navigation must keep the utility section separate.");
assert.match(index, /data-plan/u, "Dashboard must retain the real owner-action summary.");
assert.match(index, /data-queue/u, "Dashboard must retain real work-in-motion status.");

assert.doesNotMatch(index, /data-command-widgets/u, "Removed expandable command cards must not return.");
assert.doesNotMatch(index, /data-mobile-command|data-mobile-bell|data-mobile-user-btn/u, "Mobile top chrome must not carry command, notification, or user navigation.");
assert.doesNotMatch(index, /data-operating-spaces/u, "Dashboard must not duplicate navigation as operating-space cards.");
assert.doesNotMatch(index, /data-command-snapshot/u, "Dashboard must not duplicate the business brief with another snapshot.");
assert.doesNotMatch(index, /class="quick-card"/u, "Removed quick-action card must stay removed.");
assert.doesNotMatch(index, /class="chatbox-tools"/u, "Chat must not carry a second row of settings/navigation buttons.");
assert.doesNotMatch(main, /The brain picks the lightest model/u, "Dashboard copy must show intelligence through behavior instead of explaining model routing.");

assert.match(main, /function renderDashboardBrief\(\)/u, "Dashboard brief must be rendered from application state.");
assert.match(main, /const plan = todaysPlan\(\)/u, "Dashboard brief must use real plan state.");
assert.match(main, /const leads = visible\(store\.state\.leads \|\| \[\]\)/u, "Dashboard brief must use organization-scoped leads.");
assert.match(main, /const accounting = moneyView\(\)/u, "Dashboard brief must use confirmed accounting state.");
assert.match(main, /renderDashboardBrief\(\);/u, "Console render must refresh the dashboard brief.");
// The drag/minimize/hotkey/right-click "Console" mobility subsystem
// (setChatboxMinimized, bindChatboxMobility, CHATBOX_POSITION_KEY, the
// Ctrl-backtick summon hotkey, etc.) only ever operated on the removed
// [data-chatbox] element. It has been deleted along with that element —
// see the removed-pet assertions above — rather than left bound to
// nothing.
assert.doesNotMatch(main, /bindChatboxMobility/u, "Dead chatbox drag/hotkey subsystem must not come back once its target element is gone.");
assert.match(main, /const mainItems = items\.filter\(\(n\) => n\.navZone !== "bottom"\)/u, "The enterprise sidebar keeps permitted business modules in its main section.");
assert.match(main, /const bottomItems = items\.filter\(\(n\) => n\.navZone === "bottom"\)/u, "The enterprise sidebar keeps structural utilities in the pinned bottom section without duplicate modules.");
assert.match(main, /const items = orderedNavItems\(\{ includeDashboardWidgets: true \}\);/u, "All sections must use the same permitted registry and ordering.");
assert.match(main, /const MOBILE_DOCK_IDS = \["dashboard", "media", "content", "analytics", "leads"\]/u, "Phone dock must keep media, publishing, social analytics, and the unified CRM one tap away.");
assert.doesNotMatch(main, /renderAssetCloud|\.\/assetcloud\.js|id:\s*"assets"/u, "Removed Asset Cloud must not blank the shell through stale imports or navigation.");
assert.doesNotMatch(index, /data-nav-id="assets"/u, "Removed Asset Cloud must not remain in the command rail.");
assert.doesNotMatch(flowMap, /ws:\s*"assets"/u, "Flow-map delivery must not route into the removed Asset Cloud workspace.");
assert.match(main, /data-mobile-more/u, "Phone dock must expose the complete navigation through More.");
assert.match(main, /const willOpen = !mobileNavOpen;[\s\S]*setMobileNav\(willOpen, \{ restoreFocus: !willOpen \}\)/u, "More must open and close the existing mobile drawer with focus restoration.");
assert.match(main, /const MOBILE_NAV_FOCUSABLE[\s\S]*function mobileNavFocusables/u, "Mobile drawer must define one visible focus order.");
assert.match(main, /sidebar\.setAttribute\("role", "dialog"\)[\s\S]*sidebar\.setAttribute\("aria-modal", "true"\)/u, "Open mobile drawer must expose modal dialog semantics.");
assert.match(main, /e\.key === "Tab" && mobileNavOpen[\s\S]*focusWithoutScroll\(e\.shiftKey \? last : first\)/u, "Mobile drawer must trap forward and reverse keyboard focus.");
assert.match(main, /e\.key === "Escape" && mobileNavOpen[\s\S]*setMobileNav\(false, \{ restoreFocus: true \}\)/u, "Escape must close the mobile drawer and restore focus to More.");
assert.match(css, /\.mobile-bottom-nav\s*\{[\s\S]*?grid-template-columns:\s*repeat\(6, minmax\(0, 1fr\)\)/u, "Phone dock must fit six controls without horizontal clipping.");
assert.match(css, /Mobile shell cleanup: bottom dock only\.[\s\S]*?@media \(max-width: 900px\)[\s\S]*?--mobile-admin-topbar:\s*0px\s*!important/u, "Compact base shell must not reserve height for a second mobile nav bar.");
assert.match(css, /Mobile shell cleanup: bottom dock only\.[\s\S]*?@media \(max-width: 900px\)[\s\S]*?\.os-command-rail,[\s\S]*?\.mobile-admin-homebar\s*\{[\s\S]*?display:\s*none\s*!important/u, "Compact base shell must hide the top nav surfaces.");
assert.match(css, /Mobile shell cleanup: bottom dock only\.[\s\S]*?@media \(max-width: 900px\)[\s\S]*?\.sidebar:not\(\.is-expanded\)\s*\{[\s\S]*?display:\s*none\s*!important/u, "Compact base shell must remove the collapsed sidebar launcher so the bottom dock is the only mobile nav.");
assert.match(css, /Mobile shell cleanup: bottom dock only\.[\s\S]*?@media \(max-width: 900px\)[\s\S]*?\.mobile-bottom-nav\s*\{[\s\S]*?display:\s*grid\s*!important/u, "Compact base shell must keep the bottom dock visible through tablet-width mobile.");
assert.match(css, /Final compact nav guard:[\s\S]*?@media \(max-width: 900px\)[\s\S]*?\.topbar2,[\s\S]*?\.os-command-rail,[\s\S]*?\.mobile-admin-homebar,[\s\S]*?\.os-system-line\s*\{[\s\S]*?display:\s*none\s*!important/u, "Final compact guard must hide every top/status chrome bar on phones and narrow tablets.");
assert.match(css, /Final compact nav guard:[\s\S]*?@media \(max-width: 900px\)[\s\S]*?\.phantom > \.sidebar:not\(\.is-expanded\)\s*\{[\s\S]*?display:\s*none\s*!important/u, "Final compact guard must keep the collapsed sidebar hidden until More opens it.");
assert.match(css, /Final compact nav guard:[\s\S]*?@media \(max-width: 900px\)[\s\S]*?\.mobile-bottom-nav\s*\{[\s\S]*?display:\s*grid\s*!important/u, "Final compact guard must leave the bottom dock as the one mobile nav.");
assert.match(css, /@media \(max-width: 767px\)[\s\S]*?\.sidebar\s*\{[\s\S]*?display:\s*none\s*!important[\s\S]*?\.sidebar\.is-expanded\s*\{[\s\S]*?display:\s*flex\s*!important/u, "Phone sidebar must be drawer-only so it cannot duplicate the bottom nav.");
assert.match(css, /\.sidebar:not\(\.is-expanded\)\s*\{\s*display:\s*none\s*!important;\s*\}/u, "Final phone chrome must keep the sidebar hidden until More opens it.");
assert.match(css, /@media \(max-width: 640px\)[\s\S]*?\.ch-card-h\s*\{[\s\S]*?flex-direction:\s*column/u, "Analytics mobile card headers must stack instead of squeezing copy into one-word columns.");
assert.match(css, /\.dashboard-brief\s*\{/u, "Compact business brief must have dashboard styling.");
assert.match(css, /\.dashboard-brief-metrics\s*\{/u, "Business snapshot must have a stable responsive layout.");
assert.match(css, /\.chatbox\.is-minimized\s*\{/u, "Phantom Console must have a real collapsed state.");
assert.match(css, /\.pc-minimize/u, "Phantom Console minimize must share the header action styling.");
assert.match(css, /\.pc-minimize\s*\{[\s\S]*?position:\s*absolute/u, "Console minimize control must be pinned to the panel corner, not the normal button row.");
assert.match(css, /\.console \.chatbox\.is-floating\s*\{[\s\S]*?position:\s*fixed !important/u, "Dragged console must float above the dashboard layout.");
assert.match(css, /\.console \.chatbox\.is-minimized\s*\{[\s\S]*?width:\s*min\(360px/u, "Minimized console must collapse into a compact dock pill.");
assert.match(css, /\.chatbox-context-menu\s*\{/u, "Console must expose a right-click context menu.");
assert.match(css, /\.chatbox\.is-typing::after/u, "Console must render a subtle Phantom presence while typing.");
assert.doesNotMatch(commandOsCss, /data-chatbox-minimized="true"[\s\S]{0,220}\.chatbox-head \.pc-actions,[\s\S]{0,280}display:\s*none\s*!important/u, "Collapsed Command OS must keep the restore control clickable.");
assert.match(commandOsCss, /\.chatbox-head \.pc-mode,[\s\S]*?\.chatbox-head \.pc-settings,[\s\S]*?\.chatbox-head \.pc-menu\s*\{[\s\S]*?display:\s*none\s*!important/u, "Collapsed Command OS should hide only non-restore header controls.");
assert.match(commandOsCss, /@media \(max-width: 900px\)[\s\S]*?\.phantom\.command-os-enabled \.os-command-rail\s*\{[\s\S]*?display:\s*none\s*!important/u, "Compact Command OS must not render a duplicate top navigation rail.");
assert.match(commandOsCss, /@media \(max-width: 900px\)[\s\S]*?--mobile-admin-topbar:\s*0px\s*!important/u, "Compact Command OS must not reserve height for a second mobile nav bar.");
assert.match(commandOsCss, /@media \(max-width: 900px\)[\s\S]*?\.phantom\.command-os-enabled \.mobile-admin-homebar\s*\{[\s\S]*?display:\s*none\s*!important/u, "Compact Command OS must hide the old mobile homebar so only the bottom dock remains.");
assert.match(commandOsCss, /@media \(max-width: 900px\)[\s\S]*?\.phantom\.command-os-enabled > \.sidebar:not\(\.is-expanded\)\s*\{[\s\S]*?display:\s*none\s*!important/u, "Compact Command OS must hide the desktop sidebar until More opens it.");
assert.match(commandOsCss, /@media \(max-width: 900px\)[\s\S]*?\.phantom\.command-os-enabled \.mobile-bottom-nav\s*\{[\s\S]*?display:\s*grid\s*!important/u, "Compact Command OS must keep exactly one bottom dock visible.");
assert.match(commandOsCss, /\.app-main > \.console\.console-workspace\s*\{[\s\S]*?grid-row:\s*1\s*\/\s*-1\s*!important/u, "Desktop workspaces must span the full app-main grid when the status strip is hidden.");
assert.match(commandOsCss, /Compact layout ownership:[\s\S]*?\.phantom\.command-os-enabled \.console-center\s*\{[\s\S]*?flex-direction:\s*column\s*!important[\s\S]*?overflow:\s*visible\s*!important/u, "Compact dashboard surfaces must use one scrollable vertical flow.");
assert.match(commandOsCss, /Compact layout ownership:[\s\S]*?\.phantom\.command-os-enabled \.decision-deck\s*\{[\s\S]*?position:\s*relative\s*!important[\s\S]*?max-height:\s*none\s*!important/u, "Compact decisions must not be absolutely layered or vertically clipped.");
assert.match(commandOsCss, /Compact layout ownership:[\s\S]*?\.phantom\.command-os-enabled \.console:not\(\.console-workspace\) \.hero2-copy\s*\{[\s\S]*?position:\s*relative\s*!important/u, "Compact Phantom Console must participate in document flow instead of covering decisions.");
assert.match(commandOsCss, /Compact layout ownership:[\s\S]*?\.phantom\.command-os-enabled \.dashboard-intel-band\s*\{[\s\S]*?order:\s*4\s*!important/u, "Dashboard intelligence cards must sit below the compact brief and console, not above them like another nav bar.");
assert.match(commandOsCss, /@media \(max-width: 900px\)[\s\S]*?html\[data-command-os="2040"\] \.phantom\.command-os-enabled \.dashboard-intel-band\s*\{[\s\S]*?grid-template-columns:\s*minmax\(0, 1fr\)\s*!important/u, "Compact dashboard signals must override the later desktop three-column rule.");
assert.match(commandOsCss, /@media \(max-width: 680px\)[\s\S]*?html\[data-command-os="2040"\] \.phantom\.command-os-enabled \.dashboard-intel-grid\s*\{[\s\S]*?grid-template-columns:\s*minmax\(0, 1fr\)\s*!important/u, "Phone dashboard signals must use readable single-column summaries.");
assert.match(main, /class="decision-review-all"[\s\S]*?data-open-ws="(?:approvals|automation)"/u, "The compact decision preview must route into Automation Decisions.");
assert.match(commandOsCss, /Phone command surface:[\s\S]*?\.decision-list\s*\{[\s\S]*?grid-auto-flow:\s*row\s*!important[\s\S]*?overflow:\s*visible\s*!important/u, "Phone decisions must use a single-column flow instead of a sideways carousel.");
assert.match(commandOsCss, /Phone command surface:[\s\S]*?\.decision-card:nth-child\(n \+ 2\)\s*\{[\s\S]*?display:\s*none\s*!important/u, "Phone home must show one priority decision before the command surface.");
assert.match(commandOsCss, /Phone command surface:[\s\S]*?\.decision-card > p:not\(\.decision-evidence\)\s*\{[\s\S]*?display:\s*none\s*!important/u, "Phone home must keep the priority preview compact so the Phantom composer remains reachable.");
assert.match(commandOsCss, /Phone command surface:[\s\S]*?\.hero2-stage\s*\{[\s\S]*?display:\s*none\s*!important/u, "Phone home must remove the decorative Earth stage so the Phantom input stays reachable.");
assert.match(commandOsCss, /Final loaded mobile nav kill switch:[\s\S]*?@media \(max-width: 900px\)[\s\S]*?\.phantom \.topbar2,[\s\S]*?\.phantom \.os-command-rail,[\s\S]*?\.phantom \.mobile-admin-homebar,[\s\S]*?\.phantom \.os-system-line\s*\{[\s\S]*?display:\s*none\s*!important/u, "Last-loaded Command OS CSS must hide every duplicate compact top/status chrome surface.");
assert.match(commandOsCss, /Final loaded mobile nav kill switch:[\s\S]*?@media \(max-width: 900px\)[\s\S]*?\.phantom \.mobile-bottom-nav\s*\{[\s\S]*?display:\s*grid\s*!important/u, "Last-loaded Command OS CSS must leave the bottom dock as the only compact nav.");
assert.match(main, /chatAttachMedia\(r\.media\)/u, "Completed media must render inline in the dashboard chat.");
assert.match(main, /Byting cyberchips into the frame/u, "Creative render progress should have a specific Phantom voice.");
assert.match(css, /\.chat-media\s*\{/u, "Inline chat media needs a stable media card treatment.");
assert.match(workspaces, /data-production-core-panel/u, "PhantomOps must expose the canonical Production Core status and diagnosis surface.");
assert.match(workspaces, /function renderAdmin\(el, rerender\)[\s\S]*data-production-core-panel[\s\S]*mountProductionCorePanel\(el\.querySelector\("\[data-production-core-panel\]"\)\)/u, "The owner-only PhantomOps diagnostics route must mount Production Core.");
assert.match(productionCore, /\/api\/production-core\/commands/u, "Production Core UI commands must use the typed backend command transport.");
assert.match(productionCore, /real[\s\S]*sandbox[\s\S]*mock[\s\S]*degraded[\s\S]*unavailable/u, "Production Core UI must distinguish every truthful system-state class.");
assert.match(productionCore, /\/api\/production-core\/admin\/diagnose/u, "PhantomOps must diagnose a correlation without database access.");
assert.match(staticServer, /urlPath\.startsWith\("\/api\/production-core"\)/u, "The admin web server must proxy every Production Core API request to the authenticated backend.");

// Run the actual opportunity renderer with isolated, network-free fixtures.
// Legacy organization pulse totals cannot hide current scoped CRM prospects.
const opportunitySource = main.slice(main.indexOf("function opportunityCard()"), main.indexOf("function followUpsCard()"));
const opportunityContext = {
  pulse: null,
  store: { state: { leads: [{ status: "new", tenant: "A" }, { status: "new", tenant: "A" }, { status: "won", tenant: "A" }, { status: "new", tenant: "B" }] } },
  cachedOrganizationPulse() { return this.pulse; },
  visible(rows) { return rows.filter((row) => row.tenant === "A"); },
  signedMoney(value) { return `$${value}`; },
};
// Bind explicitly so the fixture does not depend on VM/global receiver semantics.
opportunityContext.cachedOrganizationPulse = () => opportunityContext.pulse;
runInNewContext(`${opportunitySource}; this.renderOpportunity = opportunityCard;`, opportunityContext);
assert.equal(opportunityContext.renderOpportunity().value, "2 tracked leads", "Unloaded growth metrics must retain real scoped prospects.");
opportunityContext.pulse = { managedGrowth: { available: true, openLeads: 0, proposalPipeline: 0, wonValue: 0, followUpsDue: 0 } };
assert.equal(opportunityContext.renderOpportunity().value, "2 tracked leads", "A separate growth report's zero cannot replace the CRM count.");
opportunityContext.pulse.managedGrowth.proposalPipeline = 1;
assert.equal(opportunityContext.renderOpportunity().value, "1 in proposal", "Server-backed proposal evidence retains priority.");
assert.match(opportunityContext.renderOpportunity().detail, /not confirmed bookings/u, "Proposal count cannot imply a booking or buyer intent.");

// Exercise the actual restored dashboard renderers with colliding agent IDs,
// foreign missions, unassigned legacy rows, and different security postures.
const dashboardNodes = new Map(['[data-queue]', '[data-queue-count]'].map(selector => [selector, { innerHTML: '', textContent: '' }]));
const dashboardContext = {
  tenant: 'A',
  store: { state: {
    agents: [
      { id: 'same-agent', ws: 'A', name: 'A private worker', mission: 'A private mission', status: 'active' },
      { id: 'same-agent', ws: 'B', name: 'B private worker', mission: 'B private mission', status: 'blocked' },
      { id: 'unassigned', name: 'Legacy private worker', mission: 'Legacy private mission' },
    ],
    approvals: [{ ws: 'A', status: 'pending' }, { ws: 'B', status: 'pending' }],
    security: [{ ws: 'A', posture: 'clean' }, { ws: 'B', posture: 'blocked' }, { posture: 'blocked' }],
  } },
  $: selector => dashboardNodes.get(selector),
  esc: value => String(value || ''),
  svg: () => '',
  AGENT_STATE: { active: { label: 'READY', cls: 'run' }, blocked: { label: 'BLOCKED', cls: 'block' }, idle: { label: 'QUEUED', cls: 'queue' } },
};
dashboardContext.visible = rows => rows.filter(row => row.ws === dashboardContext.tenant);
const dashboardFunctions = ['renderQueue', 'dashWidgetItems', 'accountStatusMeta'].map(name => {
  const source = main.match(new RegExp(`function ${name}\\(\\) \\{[\\s\\S]*?\\n\\}`))?.[0];
  assert.ok(source, `Missing dashboard renderer: ${name}`);
  return source;
}).join('\n');
runInNewContext(`${dashboardFunctions}; this.queue = renderQueue; this.widgets = dashWidgetItems; this.status = accountStatusMeta;`, dashboardContext);
for (const tenant of ['A', 'B', 'empty-business']) {
  dashboardContext.tenant = tenant;
  dashboardContext.queue();
  const count = tenant === 'empty-business' ? 0 : 1;
  assert.equal(dashboardNodes.get('[data-queue-count]').textContent, count, 'Dashboard work-in-motion count belongs to the selected business.');
  const html = dashboardNodes.get('[data-queue]').innerHTML;
  for (const other of ['A', 'B', 'Legacy'].filter(value => value !== tenant)) assert.doesNotMatch(html, new RegExp(`${other} private (worker|mission)`), 'Foreign and unassigned worker details cannot appear in the command center.');
  if (count) assert.match(html, new RegExp(`${tenant} private worker[\\s\\S]*${tenant} private mission`));
  assert.equal(dashboardContext.widgets().find(item => item.id === 'workers').val, count || '', 'Workforce quick-widget count uses the same business scope.');
  assert.equal(dashboardContext.status().tone, tenant === 'B' ? 'error' : 'online', 'Another business security posture cannot change the active business status.');
}
console.log("Compact command surface, scoped opportunity and dashboard tenant behavior checks passed.");
