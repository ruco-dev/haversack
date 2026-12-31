import { describe, expect, it } from 'vitest';
import {
  BROKEN_FIXTURE,
  fixtureDocumentPaths,
  fixtureSkillPaths,
  readFixture,
} from '../../../test/helpers.js';
import {
  createMarkdownFile,
  frontmatterToObject,
  parseMarkdownFile,
  removeFields,
  serializeMarkdownFile,
  setBody,
  setFields,
  splitFrontmatter,
  type MarkdownFile,
} from './markdown.js';

/** Parses text that must be valid, so tests can focus on what they check. */
function parse(text: string): MarkdownFile {
  const result = parseMarkdownFile(text);
  if (!result.ok) {
    throw new Error(`Expected valid file, got ${result.error.code}: ${result.error.message}`);
  }
  return result.value;
}

/** A small file with the things Haversack must preserve: a comment, unknown fields, inline arrays. */
const SAMPLE = [
  '---',
  'id: note_01M7G2DHM0V40J8YM54W3BFHD6',
  '# kept: written by hand',
  'title: Hello # trailing comment',
  'tags: [alpha, beta]',
  'custom_flag: true',
  'custom_map: { x: 1 }',
  'status: active',
  '---',
  '',
  '# Body',
  '',
  'Text with --- inside and a trailing newline.',
  '',
].join('\n');

describe('splitFrontmatter', () => {
  it('splits fences, YAML and body without changing a character', () => {
    const parts = splitFrontmatter('---\na: 1\n---\nBody\n');
    expect(parts).toEqual({
      opening: '---\n',
      yaml: 'a: 1\n',
      closing: '---\n',
      body: 'Body\n',
      eol: '\n',
    });
  });

  it('detects Windows line endings', () => {
    expect(splitFrontmatter('---\r\na: 1\r\n---\r\nBody')?.eol).toBe('\r\n');
  });

  it('accepts a closing fence at the very end of the file', () => {
    expect(splitFrontmatter('---\na: 1\n---')).toMatchObject({ closing: '---', body: '' });
  });

  it('accepts spaces after a fence', () => {
    expect(splitFrontmatter('---  \na: 1\n---\t\nB')).toMatchObject({ yaml: 'a: 1\n', body: 'B' });
  });

  it('accepts empty frontmatter', () => {
    expect(splitFrontmatter('---\n---\nBody')).toMatchObject({ yaml: '', body: 'Body' });
  });

  it('stops at the first closing fence, so a later "---" stays in the body', () => {
    expect(splitFrontmatter('---\na: 1\n---\nx\n---\ny\n')?.body).toBe('x\n---\ny\n');
  });

  it.each([
    ['no fence at all', 'Just text\n'],
    ['fence not on the first line', '\n---\na: 1\n---\n'],
    ['unclosed frontmatter', '---\na: 1\nBody\n'],
    ['four dashes are not a fence', '----\na: 1\n----\n'],
    ['a fence with text after it', '--- yaml\na: 1\n---\n'],
    ['empty file', ''],
  ])('returns null for %s', (_label, text) => {
    expect(splitFrontmatter(text)).toBeNull();
  });
});

describe('parseMarkdownFile errors', () => {
  it('reports a missing frontmatter block', () => {
    const result = parseMarkdownFile('# Just a note\n');
    expect(result).toMatchObject({ ok: false, error: { code: 'no_frontmatter' } });
  });

  it('reports broken YAML with the line number, instead of throwing', () => {
    const result = parseMarkdownFile(readFixture(BROKEN_FIXTURE));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('invalid_yaml');
      expect(result.error.line).toBeGreaterThanOrEqual(2);
      // A short, single-line message that is safe to show to a person or an agent.
      expect(result.error.message).not.toContain('\n');
    }
  });

  it('rejects duplicate keys instead of silently keeping one', () => {
    const result = parseMarkdownFile('---\ntitle: One\ntitle: Two\n---\n');
    expect(result).toMatchObject({ ok: false, error: { code: 'invalid_yaml' } });
  });

  it('rejects frontmatter that is not key: value fields', () => {
    expect(parseMarkdownFile('---\n- a\n- b\n---\n')).toMatchObject({
      ok: false,
      error: { code: 'invalid_yaml' },
    });
    expect(parseMarkdownFile('---\njust a sentence\n---\n')).toMatchObject({
      ok: false,
      error: { code: 'invalid_yaml' },
    });
  });

  it('accepts empty frontmatter as no fields', () => {
    expect(frontmatterToObject(parse('---\n---\nBody'))).toEqual({});
  });
});

describe('byte-for-byte round trip', () => {
  const valid = [...fixtureDocumentPaths(), ...fixtureSkillPaths()].filter(
    (p) => p !== BROKEN_FIXTURE,
  );

  it('covers the fixture repository', () => {
    expect(valid.length).toBeGreaterThanOrEqual(15);
  });

  it.each(valid)('%s is unchanged by read then write', (path) => {
    const text = readFixture(path);
    expect(serializeMarkdownFile(parse(text))).toBe(text);
  });

  it('keeps Windows line endings', () => {
    const crlf = SAMPLE.replace(/\n/g, '\r\n');
    expect(serializeMarkdownFile(parse(crlf))).toBe(crlf);
  });

  it('keeps accented characters and emoji', () => {
    const text = '---\ntitle: Lousã – Serra 🌿\n---\nÁrvore, coração\n';
    expect(serializeMarkdownFile(parse(text))).toBe(text);
  });
});

describe('reading values', () => {
  it('keeps timestamps and dates as text, not Date objects', () => {
    const fields = frontmatterToObject(parse(readFixture('knowledge/tasks/renew-domain.md')));
    expect(fields['created']).toBe('2026-11-30T10:00:00Z');
    expect(fields['due']).toBe('2027-01-15');
  });

  it('reads nested fields and nested tags', () => {
    const fields = frontmatterToObject(parse(readFixture('knowledge/notes/travel-plans-2027.md')));
    expect(fields['tags']).toEqual(['travel', 'personal', 'plans/2027']);
    expect(fields['origin']).toEqual({ kind: 'user', client: 'obsidian' });
  });
});

describe('setFields', () => {
  it('changes one field and leaves everything else exactly as it was', () => {
    const updated = serializeMarkdownFile(setFields(parse(SAMPLE), { status: 'archived' }));
    expect(updated).toBe(SAMPLE.replace('status: active', 'status: archived'));
  });

  it('keeps the comment on the line of a changed field', () => {
    const updated = serializeMarkdownFile(setFields(parse(SAMPLE), { title: 'Renamed' }));
    expect(updated).toContain('title: Renamed # trailing comment');
    expect(updated).toContain('# kept: written by hand');
  });

  it('preserves unknown fields (the spec §4.2 rule)', () => {
    const file = setFields(parse(readFixture('knowledge/notes/haversack-architecture.md')), {
      updated: '2026-12-02T20:00:00Z',
    });
    const fields = frontmatterToObject(file);
    expect(fields['review_note']).toBe('this unknown field must survive any update');
    expect(fields['updated']).toBe('2026-12-02T20:00:00Z');
  });

  it('keeps key order: existing fields stay in place, new fields go last', () => {
    const file = setFields(parse(SAMPLE), { brand_new: 'x', title: 'T' });
    expect(Object.keys(frontmatterToObject(file))).toEqual([
      'id',
      'title',
      'tags',
      'custom_flag',
      'custom_map',
      'status',
      'brand_new',
    ]);
  });

  it('keeps an inline array inline, and a list as a list', () => {
    const inline = serializeMarkdownFile(setFields(parse(SAMPLE), { tags: ['a', 'b', 'c'] }));
    expect(inline).toContain('tags: [a, b, c]');

    const list = '---\ntags:\n  - a\n  - b\n---\n';
    expect(serializeMarkdownFile(setFields(parse(list), { tags: ['a', 'b', 'c'] }))).toBe(
      '---\ntags:\n  - a\n  - b\n  - c\n---\n',
    );
  });

  it('never wraps long lines', () => {
    const tags = Array.from({ length: 40 }, (_, i) => `tag-number-${i}`);
    const updated = serializeMarkdownFile(setFields(parse(SAMPLE), { tags }));
    const line = updated.split('\n').find((l) => l.startsWith('tags:'));
    expect(line).toBe(`tags: [${tags.join(', ')}]`);
  });

  it('does not touch the body', () => {
    const before = parse(SAMPLE);
    const after = setFields(before, { status: 'archived' });
    expect(after.body).toBe(before.body);
    expect(serializeMarkdownFile(after).endsWith(before.body)).toBe(true);
  });

  it('does not change the original file object', () => {
    const before = parse(SAMPLE);
    setFields(before, { status: 'archived' });
    expect(serializeMarkdownFile(before)).toBe(SAMPLE);
  });

  it('keeps Windows line endings in the rewritten frontmatter', () => {
    const crlf = SAMPLE.replace(/\n/g, '\r\n');
    const updated = serializeMarkdownFile(setFields(parse(crlf), { status: 'archived' }));
    expect(updated).toBe(crlf.replace('status: active', 'status: archived'));
    expect(updated).not.toMatch(/[^\r]\n/);
  });

  it('writes accented text as is, without escapes', () => {
    const updated = serializeMarkdownFile(setFields(parse(SAMPLE), { title: 'Lousã – Árvore' }));
    expect(updated).toContain('title: Lousã – Árvore # trailing comment');
  });

  it('can add the first field to empty frontmatter', () => {
    const updated = serializeMarkdownFile(setFields(parse('---\n---\nBody'), { title: 'Hi' }));
    expect(updated).toBe('---\ntitle: Hi\n---\nBody');
  });

  it('refuses undefined instead of writing a null by accident', () => {
    expect(() => setFields(parse(SAMPLE), { status: undefined })).toThrow(TypeError);
  });

  it('produces text that reads back to the same fields', () => {
    const file = setFields(parse(SAMPLE), { title: 'Line one\nline two', tags: [] });
    const reread = frontmatterToObject(parse(serializeMarkdownFile(file)));
    expect(reread['title']).toBe('Line one\nline two');
    expect(reread['tags']).toEqual([]);
  });
});

describe('setFields edits in place', () => {
  it('changes only the value of a field, by exactly those characters', () => {
    const before = parse(SAMPLE);
    const after = setFields(before, { title: 'X' });
    const [oldText, newText] = [serializeMarkdownFile(before), serializeMarkdownFile(after)];
    // Everything before and after the changed value is identical.
    expect(newText.replace('title: X', 'title: Hello')).toBe(oldText);
  });

  it('does not reformat other inline arrays or maps when an unrelated field changes', () => {
    const text = '---\ntags: [a, b]\nrel: { k: v }\nupdated: 2026-01-01T00:00:00Z\n---\n';
    const updated = serializeMarkdownFile(
      setFields(parse(text), { updated: '2026-12-02T20:00:00Z' }),
    );
    expect(updated).toBe(text.replace('2026-01-01T00:00:00Z', '2026-12-02T20:00:00Z'));
  });

  it('keeps quotes style decisions that the library makes for tricky text', () => {
    const file = parse('---\nid: x\n---\n');
    const tricky = [
      'a: b',
      'x # not a comment',
      '- not a list',
      '[not, a, list]',
      "it's",
      'say "hi"',
      '123',
      'true',
      'null',
      '~',
      '2026-01-01',
      '  padded  ',
      '@at',
      '`tick',
      '!bang',
      '&anchor',
      '*alias',
      '%percent',
      '',
      'Lousã 🌿',
    ];
    for (const value of tricky) {
      for (const start of ['---\nt: old\n---\n', '---\nt: "old"\n---\n', "---\nt: 'old'\n---\n"]) {
        const reread = frontmatterToObject(
          parse(serializeMarkdownFile(setFields(parse(start), { t: value }))),
        );
        expect(reread['t']).toBe(value);
      }
    }
    expect(file.body).toBe('');
  });

  it('writes values that need several lines without breaking the next field', () => {
    const text = '---\nt: old\nnext: keep\n---\n';
    const file = setFields(parse(text), { t: 'line one\nline two\n' });
    const fields = frontmatterToObject(parse(serializeMarkdownFile(file)));
    expect(fields).toEqual({ t: 'line one\nline two\n', next: 'keep' });
  });

  it.each([
    ['a number', 42],
    ['a boolean', false],
    ['null', null],
  ])('replaces a text value with %s', (_label, value) => {
    const updated = serializeMarkdownFile(
      setFields(parse('---\nt: old # c\nu: 1\n---\n'), { t: value }),
    );
    expect(updated).toBe(`---\nt: ${String(value)} # c\nu: 1\n---\n`);
  });

  it('turns a text value into a list and back, keeping the other fields', () => {
    const asList = setFields(parse('---\na: 1\nt: old\nz: 3\n---\n'), { t: ['x', 'y'] });
    expect(frontmatterToObject(asList)).toEqual({ a: 1, t: ['x', 'y'], z: 3 });
    const back = setFields(asList, { t: 'plain' });
    expect(frontmatterToObject(back)).toEqual({ a: 1, t: 'plain', z: 3 });
  });

  it('edits a field with an empty value', () => {
    const updated = serializeMarkdownFile(
      setFields(parse('---\nt:\nu: 1\n---\n'), { t: 'now set' }),
    );
    expect(frontmatterToObject(parse(updated))).toEqual({ t: 'now set', u: 1 });
  });

  it('edits values inside quotes and on lines with Windows endings', () => {
    const crlf = '---\r\nt: "old"\r\nu: 1\r\n---\r\nBody\r\n';
    const updated = serializeMarkdownFile(setFields(parse(crlf), { t: 'new', v: [1] }));
    expect(updated).not.toMatch(/[^\r]\n/);
    expect(frontmatterToObject(parse(updated))).toEqual({ t: 'new', u: 1, v: [1] });
  });

  it('appends to frontmatter that ends in a comment, and to comment-only frontmatter', () => {
    expect(serializeMarkdownFile(setFields(parse('---\na: 1\n# end\n---\n'), { b: 2 }))).toBe(
      '---\na: 1\n# end\nb: 2\n---\n',
    );
    expect(serializeMarkdownFile(setFields(parse('---\n# only a comment\n---\n'), { b: 2 }))).toBe(
      '---\n# only a comment\nb: 2\n---\n',
    );
  });

  it('falls back to rewriting when frontmatter is one inline map, keeping all content', () => {
    const file = setFields(parse('---\n{ a: 1, b: 2 }\n---\nBody'), { c: 3 });
    expect(frontmatterToObject(file)).toEqual({ a: 1, b: 2, c: 3 });
    expect(file.body).toBe('Body');
  });

  it('keeps the file valid and the invariant doc = parse(yaml) after many edits', () => {
    let file = parse(SAMPLE);
    for (let i = 0; i < 25; i += 1) {
      file = setFields(file, {
        counter: i,
        tags: [`t${i}`],
        status: i % 2 === 0 ? 'active' : 'archived',
      });
    }
    const reread = parse(serializeMarkdownFile(file));
    expect(frontmatterToObject(reread)).toEqual(frontmatterToObject(file));
    expect(reread.body).toBe(file.body);
  });
});

describe('removeFields', () => {
  it('removes only the named fields', () => {
    const updated = serializeMarkdownFile(removeFields(parse(SAMPLE), ['custom_flag', 'nope']));
    expect(updated).toBe(SAMPLE.replace('custom_flag: true\n', ''));
  });

  it('removes a field that has a trailing comment, along with its line', () => {
    expect(serializeMarkdownFile(removeFields(parse(SAMPLE), ['title']))).toBe(
      SAMPLE.replace('title: Hello # trailing comment\n', ''),
    );
  });

  it('removes first, middle and last fields of a block list', () => {
    const text = '---\na: 1\nlist:\n  - x\n  - y\nb: 2\nlast: [p, q]\n---\nBody\n';
    expect(serializeMarkdownFile(removeFields(parse(text), ['a']))).toBe(
      '---\nlist:\n  - x\n  - y\nb: 2\nlast: [p, q]\n---\nBody\n',
    );
    expect(serializeMarkdownFile(removeFields(parse(text), ['list']))).toBe(
      '---\na: 1\nb: 2\nlast: [p, q]\n---\nBody\n',
    );
    expect(serializeMarkdownFile(removeFields(parse(text), ['last']))).toBe(
      '---\na: 1\nlist:\n  - x\n  - y\nb: 2\n---\nBody\n',
    );
  });

  it('removes a nested map field without touching its neighbours', () => {
    const text = '---\norigin:\n  kind: user\n  client: obsidian\ntitle: T\n---\n';
    expect(serializeMarkdownFile(removeFields(parse(text), ['origin']))).toBe(
      '---\ntitle: T\n---\n',
    );
  });

  it('returns the same text when the field is missing', () => {
    expect(serializeMarkdownFile(removeFields(parse(SAMPLE), ['nope']))).toBe(SAMPLE);
  });

  it('leaves empty frontmatter when every field is removed', () => {
    const file = removeFields(parse('---\na: 1\n---\nBody'), ['a']);
    expect(serializeMarkdownFile(file)).toBe('---\n---\nBody');
  });

  it('falls back to rewriting for inline frontmatter, keeping the other fields', () => {
    const file = removeFields(parse('---\n{ a: 1, b: 2 }\n---\n'), ['a']);
    expect(frontmatterToObject(file)).toEqual({ b: 2 });
  });

  it('keeps Windows line endings', () => {
    const crlf = SAMPLE.replace(/\n/g, '\r\n');
    const updated = serializeMarkdownFile(removeFields(parse(crlf), ['custom_flag']));
    expect(updated).toBe(crlf.replace('custom_flag: true\r\n', ''));
  });
});

describe('setBody', () => {
  it('replaces the body and leaves the frontmatter byte for byte', () => {
    const updated = serializeMarkdownFile(setBody(parse(SAMPLE), '\nNew body\n'));
    expect(updated.startsWith(SAMPLE.slice(0, SAMPLE.indexOf('\n# Body')))).toBe(true);
    expect(updated.endsWith('---\n\nNew body\n')).toBe(true);
  });

  it('adds a line break after a closing fence that ended the file', () => {
    const updated = serializeMarkdownFile(setBody(parse('---\na: 1\n---'), 'Text'));
    expect(updated).toBe('---\na: 1\n---\nText');
  });
});

describe('createMarkdownFile', () => {
  it('writes fields, a blank line, then the body', () => {
    const text = serializeMarkdownFile(
      createMarkdownFile({ id: 'note_01M7G2DHM0V40J8YM54W3BFHD6', tags: ['a'] }, '# Title\n'),
    );
    expect(text).toBe('---\nid: note_01M7G2DHM0V40J8YM54W3BFHD6\ntags:\n  - a\n---\n\n# Title\n');
  });

  it('reads back to the same fields and body', () => {
    const fields = { title: 'Lousã', n: 3, nested: { ok: true } };
    const file = parse(serializeMarkdownFile(createMarkdownFile(fields, 'Body\n')));
    expect(frontmatterToObject(file)).toEqual(fields);
    expect(file.body).toBe('\nBody\n');
  });

  it('does not add a second blank line when the body already starts with one', () => {
    const text = serializeMarkdownFile(createMarkdownFile({ a: 1 }, '\nBody'));
    expect(text).toBe('---\na: 1\n---\n\nBody');
  });

  it('uses Windows line endings when asked', () => {
    const text = serializeMarkdownFile(createMarkdownFile({ a: 1, b: [2] }, 'x', '\r\n'));
    expect(text).not.toMatch(/[^\r]\n/);
  });
});
