/**
 * Security (spec §11): client tokens, permissions, privacy ceilings and secret scanning.
 * Secret scanning is implemented in Phase 1, Step 6; client tokens in Phase 2b, Step 1.
 */
export { ClientRegistry, RegistryError, TOKEN_PREFIX } from './clients.js';
export type { ClientRecord, ClientScope, VerifiedClient } from './clients.js';
export {
  ensureLocalClient,
  LOCAL_CLIENT_PREFIX,
  localClientName,
  localTokenPath,
  readLocalToken,
} from './local-client.js';
export { newSecretFindings, scanForSecrets } from './secrets.js';
export type { SecretFinding } from './secrets.js';
