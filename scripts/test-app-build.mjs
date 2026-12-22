import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const indexPath = fileURLToPath(new URL('../app/index.html', import.meta.url));
const index = readFileSync(indexPath, 'utf8');
const build = index.match(/window\.PHANTOM_BUILD\s*=\s*"(phantom-live-\d{8}-\d+)"/u)?.[1];
if (!build) throw new Error('The current PhantomForce app build id is unavailable.');

export const currentAppBuild = build;
