import { describe, expect, it } from 'vitest';
import {
  createIdGenerator,
  DOCUMENT_TYPES,
  generateId,
  idCreatedAt,
  ID_PREFIXES,
  isDocumentType,
  isValidId,
  parseId,
} from './ids.js';

/** A real ID from the fixture repository. */
const FIXTURE_ID = 'note_01M7G2DHM0V40J8YM54W3BFHD6';

describe('generateId', () => {
  it.each(ID_PREFIXES)('creates a valid %s ID', (prefix) => {
    const id = generateId(prefix);
    expect(id.startsWith(`${prefix}_`)).toBe(true);
    expect(isValidId(id, prefix)).toBe(true);
  });

  it('never repeats and keeps creation order, even within one millisecond', () => {
    const generate = createIdGenerator(() => Date.UTC(2026, 11, 2, 12, 0, 0));
    const ids = Array.from({ length: 1_000 }, () => generate('note'));
    expect(new Set(ids).size).toBe(ids.length);
    expect([...ids].sort()).toEqual(ids);
  });

  it('sorts by creation time across milliseconds', () => {
    let time = Date.UTC(2026, 0, 1);
    const generate = createIdGenerator(() => time);
    const earlier = generate('note');
    time = Date.UTC(2026, 0, 2);
    const later = generate('note');
    expect(earlier < later).toBe(true);
  });

  it('never goes back in time, so a later ID cannot sort before an earlier one', () => {
    let time = Date.UTC(2026, 0, 2);
    const generate = createIdGenerator(() => time);
    const first = generate('note');
    time = Date.UTC(2026, 0, 1); // the clock jumps back a day
    expect(generate('note') > first).toBe(true);
  });

  it('keeps separate ordering state per generator', () => {
    const fixed = (): number => Date.UTC(2026, 5, 1);
    const a = createIdGenerator(fixed)('note');
    const b = createIdGenerator(fixed)('note');
    // Same instant: the first 10 ULID characters (the timestamp) are identical, the rest random.
    expect(a.slice(5, 15)).toBe(b.slice(5, 15));
    expect(a).not.toBe(b);
  });
});

describe('parseId', () => {
  it('splits a valid ID', () => {
    expect(parseId(FIXTURE_ID)).toEqual({ prefix: 'note', ulid: '01M7G2DHM0V40J8YM54W3BFHD6' });
  });

  it.each([
    ['empty', ''],
    ['no prefix', '01M7G2DHM0V40J8YM54W3BFHD6'],
    ['unknown prefix', 'memo_01M7G2DHM0V40J8YM54W3BFHD6'],
    ['uppercase prefix', 'NOTE_01M7G2DHM0V40J8YM54W3BFHD6'],
    ['lowercase ULID', 'note_01m7g2dhm0v40j8ym54w3bfhd6'],
    ['too short', 'note_01M7G2DHM0V40J8YM54W3BFHD'],
    ['too long', 'note_01M7G2DHM0V40J8YM54W3BFHD66'],
    ['letter U is not in the alphabet', 'note_01M7G2DHM0V40J8YM54W3BFHDU'],
    ['letter I is not in the alphabet', 'note_01M7G2DHM0V40J8YM54W3BFHDI'],
    ['timestamp overflow (first char above 7)', 'note_81M7G2DHM0V40J8YM54W3BFHD6'],
    ['trailing space', `${FIXTURE_ID} `],
    ['old daily-counter format', 'note_20261201_001'],
  ])('rejects %s', (_label, value) => {
    expect(parseId(value)).toBeNull();
    expect(isValidId(value)).toBe(false);
  });
});

describe('isValidId', () => {
  it('checks the expected prefix when given', () => {
    expect(isValidId(FIXTURE_ID, 'note')).toBe(true);
    expect(isValidId(FIXTURE_ID, 'task')).toBe(false);
  });
});

describe('idCreatedAt', () => {
  it('returns the time the ID was made', () => {
    const when = Date.UTC(2026, 11, 2, 19, 30, 0);
    const id = createIdGenerator(() => when)('decision');
    expect(idCreatedAt(id).getTime()).toBe(when);
  });

  it('decodes a fixture ID to a date in November 2026', () => {
    const date = idCreatedAt(FIXTURE_ID);
    expect(date.getUTCFullYear()).toBe(2026);
    expect(date.getUTCMonth()).toBe(10);
  });

  it('throws on an invalid ID', () => {
    expect(() => idCreatedAt('nope')).toThrow('Not a valid Haversack ID');
  });
});

describe('document types', () => {
  it('matches the spec §4.1 list', () => {
    expect([...DOCUMENT_TYPES]).toEqual([
      'note',
      'fact',
      'instruction',
      'decision',
      'project',
      'reference',
      'task',
    ]);
  });

  it('recognises only document types, not skill', () => {
    expect(isDocumentType('note')).toBe(true);
    expect(isDocumentType('skill')).toBe(false);
  });
});
