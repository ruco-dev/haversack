import { describe, expect, it } from 'vitest';
import { fixtureDocumentPaths, fixtureSkillPaths, readFixture } from '../../../test/helpers.js';
import { newSecretFindings, scanForSecrets } from './secrets.js';

// Test values are assembled from parts so this file does not itself look like a leaked secret.
const AWS = 'AKIA' + 'IOSFODNN7EXAMPLE';
const GITHUB = 'ghp_' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8';
const ANTHROPIC = 'sk-ant-' + 'api03-AbCdEfGhIjKlMnOpQrStUvWx';
const SLACK = 'xoxb-' + '1234567890-abcdefghij';
const STRIPE = 'sk_live_' + '4eC39HqLyjWDarjtT1zdp7dc';
const GOOGLE = 'AIza' + 'SyA-1234567890abcdefghijklmnopqrstu';
const JWT =
  'eyJhbGciOiJIUzI1NiJ9.' + 'eyJzdWIiOiIxMjM0NTY3ODkwIn0.' + 'SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV';
const IBAN = 'PT50' + '000201231234567890154';
const CARD = '4111 1111 ' + '1111 1111';

/** The rules that matched, in order. */
function rules(text: string): string[] {
  return scanForSecrets(text).map((f) => f.rule);
}

describe('scanForSecrets', () => {
  it.each([
    ['aws-access-key', `key ${AWS}`],
    ['github-token', `token ${GITHUB}`],
    ['anthropic-key', `export KEY=${ANTHROPIC}`],
    ['slack-token', SLACK],
    ['stripe-live-key', STRIPE],
    ['google-api-key', GOOGLE],
    ['jwt', `Bearer ${JWT}`],
    ['private-key', '-----BEGIN ' + 'RSA PRIVATE KEY-----\nabc'],
    ['private-key', '-----BEGIN ' + 'PRIVATE KEY-----'],
    ['url-credentials', 'postgres://admin:s3cr3tPass@db.example.com/app'],
    ['iban', `Pay to ${IBAN}.`],
    ['iban', 'IBAN GB82 WEST 1234 5698 7654 32'],
    ['card-number', `card ${CARD}`],
    ['card-number', 'card 4111-1111-1111-1111'],
    ['credential-assignment', 'password: "Tr0ub4dor&3xK9"'],
    ['credential-assignment', 'API_KEY=q8Zr2LmW9xTb4Vn7'],
  ])('finds %s', (rule, text) => {
    expect(rules(text)).toContain(rule);
  });

  it('reports the line, and never the whole secret', () => {
    const [finding] = scanForSecrets(`first line\nsecond ${AWS} here`);
    expect(finding).toEqual({ rule: 'aws-access-key', line: 2, preview: 'AKIA… (20 chars)' });
    expect(JSON.stringify(scanForSecrets(`${GITHUB}\n${IBAN}`))).not.toContain(GITHUB.slice(8));
    expect(JSON.stringify(scanForSecrets(IBAN))).not.toContain(IBAN.slice(8));
  });

  it('counts lines the same with Windows line endings', () => {
    expect(scanForSecrets(`a\r\nb\r\n${AWS}`)[0]?.line).toBe(3);
  });

  it.each([
    'Kyoto in April, budget 2000 euros.',
    'phone 900 000 000',
    'created: 2026-12-02T19:30:00Z',
    'id: note_01M7G2DHM0V40J8YM54W3BFHD6',
    'password: <your-password>',
    'password: changeme123',
    'token: ${GITHUB_TOKEN}',
    'api_key: your_api_key_here',
    'password = hunter2',
    'password: xxxxxxxxxxxx',
    'Rotate the password every 90 days.',
    'IBAN PT50 0000 0000 0000 0000 0000 0',
    'card 4111 1111 1111 1112',
    'https://example.com/page?x=1',
    'sk-short',
    'The token: must be kept private',
  ])('does not flag %j', (text) => {
    expect(rules(text)).toEqual([]);
  });

  it('flags the same rule once per line, and again on another line', () => {
    expect(rules(`${AWS} ${AWS}`)).toEqual(['aws-access-key']);
    expect(rules(`${AWS}\n${AWS}`)).toEqual(['aws-access-key', 'aws-access-key']);
  });

  it('handles empty and huge input', () => {
    expect(scanForSecrets('')).toEqual([]);
    expect(scanForSecrets('a '.repeat(200_000))).toEqual([]);
  });

  it('finds nothing in any fixture file', () => {
    for (const path of [...fixtureDocumentPaths(), ...fixtureSkillPaths()]) {
      expect(scanForSecrets(readFixture(path)), path).toEqual([]);
    }
  });
});

describe('newSecretFindings', () => {
  it('ignores a secret that was already in the text', () => {
    const before = `old ${AWS}\n`;
    expect(newSecretFindings(before, `${before}more text\n`)).toEqual([]);
    expect(newSecretFindings(before, `intro\n${before}`)).toEqual([]);
  });

  it('reports only the new one, and a second copy of an old one', () => {
    const before = `old ${AWS}\n`;
    expect(newSecretFindings(before, `${before}new ${GITHUB}\n`).map((f) => f.rule)).toEqual([
      'github-token',
    ]);
    expect(newSecretFindings(before, `${before}${before}`).map((f) => f.rule)).toEqual([
      'aws-access-key',
    ]);
  });

  it('treats everything as new when there was nothing before', () => {
    expect(newSecretFindings('', AWS)).toHaveLength(1);
  });
});
