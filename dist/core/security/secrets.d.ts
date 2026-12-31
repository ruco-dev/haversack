/**
 * Secret scanning (spec §11.6): finds API keys, private keys, passwords, tokens, bank account
 * and card numbers in text before it is written or committed.
 *
 * Design rules:
 * - **A finding never contains the secret.** It names the rule, the line, and a masked preview
 *   (the first four characters and the length), so a report or log cannot leak what it reports.
 * - Rules prefer **fewer false alarms**: provider keys are matched by their exact shape;
 *   "password = …" lines are checked for placeholders and randomness; numbers must pass their
 *   checksum (IBAN mod 97, card Luhn).
 * - This is a safety net, not a guarantee. It catches the common accidents.
 */
/** One thing that looks like a secret. */
export interface SecretFinding {
    /** Which rule matched, e.g. `aws-access-key`. */
    readonly rule: string;
    /** Line number, starting at 1. */
    readonly line: number;
    /** A masked preview: never the whole value. */
    readonly preview: string;
}
/**
 * Looks for secrets in a text.
 *
 * @returns Findings in order of appearance, at most one per rule and line. Empty when clean.
 */
export declare function scanForSecrets(text: string): SecretFinding[];
/**
 * The findings in `after` that were not already in `before`.
 *
 * An edit that does not touch an old secret should not be blocked by it; only secrets the
 * edit introduces count. Line numbers are ignored when comparing, since edits move lines.
 */
export declare function newSecretFindings(before: string, after: string): SecretFinding[];
