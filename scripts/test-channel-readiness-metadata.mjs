import assert from 'node:assert/strict';
import { CHANNEL_METADATA_SCENARIOS, validateChannelMetadataFixtures } from './fixtures/channel-readiness-metadata.mjs';

const result = await validateChannelMetadataFixtures();
assert.equal(result.ok, true);
assert.equal(result.scenarios.length, CHANNEL_METADATA_SCENARIOS.length);
assert.equal(result.nativeLoads, CHANNEL_METADATA_SCENARIOS.length * 4);
assert.equal(result.genericNormalizations, CHANNEL_METADATA_SCENARIOS.length);
for (const guard of ['deniedMutations', 'deniedScopes', 'deniedSessions', 'deniedCredentialHeaders', 'deniedUnknownRoutes']) {
  assert.equal(result[guard], CHANNEL_METADATA_SCENARIOS.length, guard);
}
assert.equal(result.rejectedWrongTenantResponses, 4);
for (const counter of ['networkRequests', 'providerOperations', 'productionReads', 'productWrites']) assert.equal(result[counter], 0, counter);
console.log(`PASS channel metadata: ${result.scenarios.length} scenarios, ${result.nativeLoads} actual native client loads, ${result.genericNormalizations} generic normalizations, ${CHANNEL_METADATA_SCENARIOS.length * 5 + result.rejectedWrongTenantResponses} method/scope/route rejections; no network, providers or production data.`);
