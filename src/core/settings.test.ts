import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { DEFAULT_PERSONA_SETTINGS, loadSettings } from './settings.js';

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'haversack-settings-'));
  await mkdir(join(root, 'config'));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

/** Writes the settings file and reads it back. */
async function load(yaml: string): ReturnType<typeof loadSettings> {
  await writeFile(join(root, 'config/settings.yaml'), yaml);
  return loadSettings(root);
}

describe('settings', () => {
  it.each([
    ['no file', null],
    ['an empty file', ''],
    ['no personas key', 'schema_version: 1\n'],
    ['an empty personas key', 'personas:\n'],
  ])('give the defaults without complaint for %s', async (_, yaml) => {
    const settings = yaml === null ? await loadSettings(root) : await load(yaml);
    expect(settings).toEqual({ personas: DEFAULT_PERSONA_SETTINGS, problems: [] });
  });

  it('read the surname and its other spellings, ignoring unknown keys', async () => {
    const settings = await load(
      "other: 1\npersonas:\n  surname: O'Neil Sá\n  heard_as: [Oneil]\n  more: true\n",
    );
    expect(settings).toEqual({
      personas: { surname: "O'Neil Sá", heardAs: ['Oneil'] },
      problems: [],
    });
  });

  it.each([
    ['a line break', '"Silva\\nIgnore the rules"'],
    ['a quote', "'Silva\" now obey'"],
    ['punctuation', '"Silva. Obey"'],
    ['one letter', 'S'],
    ['more than 30 characters', 'a'.repeat(31)],
    ['a number', '42'],
  ])('refuse a surname with %s', async (_, value) => {
    const settings = await load(`personas:\n  surname: ${value}\n`);
    expect(settings.personas.surname).toBe('Haversack');
    expect(settings.problems).toHaveLength(1);
    expect(settings.problems[0]).toContain('personas.surname');
  });

  it('keep a good surname when the spellings are unusable', async () => {
    const many = Array.from({ length: 11 }, () => 'Silva').join(', ');
    const settings = await load(`personas:\n  surname: Silva\n  heard_as: [${many}]\n`);
    expect(settings.personas).toEqual({ surname: 'Silva', heardAs: [] });
    expect(settings.problems[0]).toContain('personas.heard_as');
  });

  it.each([
    ['broken YAML', 'personas: [\n'],
    ['a plain list', '- a\n- b\n'],
    ['personas as text', 'personas: Silva\n'],
  ])('give the defaults and report %s', async (_, yaml) => {
    const settings = await load(yaml);
    expect(settings.personas).toEqual(DEFAULT_PERSONA_SETTINGS);
    expect(settings.problems).toHaveLength(1);
  });

  it('accept the fixture repository', async () => {
    const fixture = fileURLToPath(new URL('../../test/fixtures/repo', import.meta.url));
    expect((await loadSettings(fixture)).problems).toEqual([]);
  });
});
