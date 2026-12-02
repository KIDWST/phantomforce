import { createHash } from 'node:crypto';
export const socialOpaque = text => createHash('sha256').update('synthetic-social-accounts:' + text).digest('base64url');
export const genericSocialPlatforms = ['tiktok', 'x', 'linkedin', 'pinterest'];
export function genericSocialAccountsFixture({ tenantId = 'synthetic-business-a', count = 2, now = Date.now(), pending = true } = {}) {
  return { ok: true, tenant_id: tenantId, can_manage_accounts: true, social_connections: { schemaVersion: 3, providers: genericSocialPlatforms.map(provider => {
    const accounts = Array.from({ length: count }, (_, i) => ({ provider, connectionId: socialOpaque(tenantId + provider + i), revision: i + 1, canReconnect: true, connectionStatus: i === 1 ? 'REAUTH_REQUIRED' : 'CONNECTED', capabilityStatus: 'ANALYTICS_READY', username: `synthetic-private-${provider}-${i}`, displayName: `Synthetic ${provider} ${i}`, accountId: `resource-${provider}-${i}`, connectionUpdatedAt: new Date(now - 60000).toISOString(), customerMessage: 'Synthetic account metadata.' }));
    const pendingAttempts = pending && count < 16 ? [{ attemptId: socialOpaque(tenantId + provider + '-attempt'), attemptVersion: 1, connectionId: socialOpaque(tenantId + provider + '-new'), platform: provider, intent: 'add', phase: 'pending', expiresAt: now + 600000, freshAuthRequired: false, message: 'Synthetic sign-in.' }] : [];
    const reservedCount = count + pendingAttempts.length;
    return { provider, name: { tiktok: 'TikTok', x: 'X', linkedin: 'LinkedIn', pinterest: 'Pinterest' }[provider], globallyAvailable: true, setup: { state: 'app_available', canConnect: reservedCount < 16, maxAccounts: 16, reservedCount, remainingSlots: 16 - reservedCount }, accounts, pendingAttempts };
  }) } };
}
