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

/** A rule that matches by shape alone. */
interface PatternRule {
  readonly name: string;
  readonly pattern: RegExp;
}

/** Provider credentials with a distinctive shape. */
const PATTERN_RULES: readonly PatternRule[] = [
  { name: 'private-key', pattern: /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY(?: BLOCK)?-----/g },
  { name: 'aws-access-key', pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  {
    name: 'github-token',
    pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,})/g,
  },
  { name: 'anthropic-key', pattern: /\bsk-ant-[A-Za-z0-9_-]{20,}/g },
  { name: 'openai-key', pattern: /\bsk-(?:proj-)?[A-Za-z0-9_-]{32,}/g },
  { name: 'slack-token', pattern: /\bxox[abprs]-[A-Za-z0-9-]{10,}/g },
  { name: 'stripe-live-key', pattern: /\b[rs]k_live_[A-Za-z0-9]{16,}/g },
  { name: 'google-api-key', pattern: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  {
    name: 'jwt',
    pattern: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
  },
  // user:password@host inside a URL.
  { name: 'url-credentials', pattern: /\b[a-z][a-z0-9+.-]*:\/\/[^\s:@/]+:[^\s@/]+@[^\s/]+/gi },
];

/** `password = value`, `api_key: "value"`, `TOKEN=value`. The value is capture group 1. */
const ASSIGNMENT =
  /\b(?:password|passwd|pwd|secret|api[_-]?key|access[_-]?key|auth[_-]?token|token)\b["']?\s*[:=]\s*["']?([^\s"'`,;]{8,})/gi;

/** Values that are obviously not real secrets. */
const PLACEHOLDER =
  /^(?:<.*>|\$\{?.*\}?|\{\{.*\}\}|x+|\*+|\.+|-+|your[-_ ].*|example.*|changeme.*|placeholder.*|redacted.*|none|null|undefined|true|false)$/i;

/** Shannon entropy in bits per character. Random strings score high; words score low. */
function entropy(value: string): number {
  const counts = new Map<string, number>();
  for (const char of value) {
    counts.set(char, (counts.get(char) ?? 0) + 1);
  }
  let bits = 0;
  for (const count of counts.values()) {
    const p = count / value.length;
    bits -= p * Math.log2(p);
  }
  return bits;
}

/** The Luhn checksum used by payment card numbers. */
function passesLuhn(digits: string): boolean {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let digit = Number(digits[i]);
    if (double) {
      digit *= 2;
      if (digit > 9) {
        digit -= 9;
      }
    }
    sum += digit;
    double = !double;
  }
  return sum % 10 === 0;
}

/** The ISO 13616 checksum of an IBAN (mod 97 must be 1). */
function passesIban(iban: string): boolean {
  if (iban.length < 15 || iban.length > 34) {
    return false;
  }
  const rearranged = iban.slice(4) + iban.slice(0, 4);
  let remainder = 0;
  for (const char of rearranged) {
    const value = /[A-Z]/.test(char) ? String(char.charCodeAt(0) - 55) : char;
    for (const digit of value) {
      remainder = (remainder * 10 + Number(digit)) % 97;
    }
  }
  return remainder === 1;
}

/** Masks a value: its first four characters and its length, nothing else. */
function mask(value: string): string {
  return `${value.slice(0, 4)}… (${String(value.length)} chars)`;
}

/**
 * Looks for secrets in a text.
 *
 * @returns Findings in order of appearance, at most one per rule and line. Empty when clean.
 */
export function scanForSecrets(text: string): SecretFinding[] {
  const findings: SecretFinding[] = [];
  const seen = new Set<string>();
  const add = (rule: string, line: number, value: string): void => {
    const key = `${rule}:${String(line)}`;
    if (!seen.has(key)) {
      seen.add(key);
      findings.push({ rule, line, preview: rule === 'private-key' ? '(key block)' : mask(value) });
    }
  };

  const lines = text.split(/\r?\n/);
  lines.forEach((content, index) => {
    const line = index + 1;
    for (const rule of PATTERN_RULES) {
      for (const match of content.matchAll(rule.pattern)) {
        add(rule.name, line, match[0]);
      }
    }
    for (const match of content.matchAll(ASSIGNMENT)) {
      const value = match[1] ?? '';
      if (!PLACEHOLDER.test(value) && entropy(value) >= 3.3) {
        add('credential-assignment', line, value);
      }
    }
    for (const match of content.matchAll(/\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]){11,30}\b/g)) {
      if (passesIban(match[0].replace(/ /g, ''))) {
        add('iban', line, match[0].replace(/ /g, ''));
      }
    }
    for (const match of content.matchAll(/\b\d(?:[ -]?\d){12,18}\b/g)) {
      const digits = match[0].replace(/[ -]/g, '');
      // A run of one repeated digit (0000…) passes the checksum but is never a real card.
      if (
        digits.length >= 13 &&
        digits.length <= 19 &&
        new Set(digits).size > 1 &&
        passesLuhn(digits)
      ) {
        add('card-number', line, digits);
      }
    }
  });
  return findings;
}

/**
 * The findings in `after` that were not already in `before`.
 *
 * An edit that does not touch an old secret should not be blocked by it; only secrets the
 * edit introduces count. Line numbers are ignored when comparing, since edits move lines.
 */
export function newSecretFindings(before: string, after: string): SecretFinding[] {
  const old = new Map<string, number>();
  for (const finding of scanForSecrets(before)) {
    const key = `${finding.rule}|${finding.preview}`;
    old.set(key, (old.get(key) ?? 0) + 1);
  }
  return scanForSecrets(after).filter((finding) => {
    const key = `${finding.rule}|${finding.preview}`;
    const left = old.get(key) ?? 0;
    if (left > 0) {
      old.set(key, left - 1);
      return false;
    }
    return true;
  });
}
