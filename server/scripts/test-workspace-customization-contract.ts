import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { ApprovedFontSchema, SurfaceStyleSchema, OrganizationConfigurationSchema } from '../src/customization/schemas.js';
import { PLATFORM_MODULES } from '../src/customization/module-registry.js';
const source = readFileSync(new URL('../../app/js/customization.js', import.meta.url), 'utf8');
const experience = readFileSync(new URL('../../app/js/workspace-experience.js', import.meta.url), 'utf8');
const constants = experience.slice(0, experience.indexOf('export const FIXED_')).replaceAll('export ', '');
const choices = vm.runInNewContext(constants + ';({fonts:WORKSPACE_FONTS,surfaces:WORKSPACE_SURFACES})') as { fonts: string[]; surfaces: string[] };
assert.deepEqual(Array.from(choices.fonts), ApprovedFontSchema.options);
assert.deepEqual(Array.from(choices.surfaces), SurfaceStyleSchema.options);
const moduleSource = source.slice(source.indexOf('const PLATFORM_MODULES = ['), source.indexOf('\nconst DEFAULT_ENTITLEMENTS'));
const functionSource = source.slice(source.indexOf('function defaultConfiguration('), source.indexOf('\nexport function currentCustomization'));
let checks = 2;
for (const tenant of ['client-chicagoshots', 'hot-flash-docs', 'gridiron-queens', 'phantomforce']) {
  const fallback = vm.runInNewContext(moduleSource + '\n' + functionSource + ';defaultConfiguration()', { currentTenantId: () => tenant });
  const parsed = OrganizationConfigurationSchema.parse(fallback);
  assert.equal(parsed.tenantId, tenant); checks++;
  assert.deepEqual(parsed.modules.map(module => module.id), PLATFORM_MODULES.map(module => module.id)); checks++;
  assert.deepEqual(parsed.modules.map(module => module.label), PLATFORM_MODULES.map(module => module.displayName)); checks++;
}
assert.equal(ApprovedFontSchema.safeParse('Instrument Sans').success, false); checks++;
assert.equal(SurfaceStyleSchema.safeParse('terminal').success, false); checks++;
console.log(JSON.stringify({ ok: true, suite: 'workspace-customization-contract', checks }));
