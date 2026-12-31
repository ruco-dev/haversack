/**
 * Audit log (spec §10.5, Phase 2b Step 4): append-only JSONL, one line per operation, in
 * `.haversack/audit/YYYY-MM.jsonl`.
 */
export { AuditLog, auditDir, readAudit } from './log.js';
export type { AuditEntry, AuditEvent, AuditInput, ReadAuditOptions } from './log.js';
