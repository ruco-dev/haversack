import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { fullName, readPersona, surnameSpellings } from './personas.js';

let root: string;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'haversack-personas-'));
  await mkdir(join(root, 'personas'));
  await mkdir(join(root, 'inbox'));
  await writeFile(join(root, 'inbox/idea.md'), 'not a persona\n');
  for (const name of ['ana', 'joão', 'maria-clara', 'rui', 'rui-haversack']) {
    await writeFile(join(root, `personas/${name}.md`), `${name}\n`);
  }
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

/** The name of the persona found for what was said, with the given surname settings. */
async function find(said: string, surname = 'Haversack', heardAs: string[] = []): Promise<unknown> {
  const persona = await readPersona(root, said, surnameSpellings({ surname, heardAs }));
  return persona?.name ?? null;
}

describe('calling a persona by full name', () => {
  it.each([
    ['Ana', 'ana'],
    ['Ana Haversack', 'ana'],
    ['ANA, have a sack', 'ana'],
    ['Joao haver sack', 'joão'],
    ['João Habersack', 'joão'],
    ['Maria Clara Haversack', 'maria-clara'],
    ['Rui Haversack', 'rui-haversack'],
    ['Haversack', null],
    ['Ana Silva', null],
    ['Zé Haversack', null],
    ['Haversack Ana', null],
    ['../inbox/idea', null],
  ])('%s → %s', async (said, expected) => {
    expect(await find(said)).toBe(expected);
  });

  it('uses a custom surname and its spellings, and no longer the product name', async () => {
    expect(await find('Ana Silva', 'Silva')).toBe('ana');
    expect(await find('Ana Sylva', 'Silva', ['Sylva'])).toBe('ana');
    expect(await find('Ana Haversack', 'Silva')).toBeNull();
    expect(await find('Ana', 'Silva')).toBe('ana');
  });

  it('introduces a persona by its full name, never doubling the surname', () => {
    expect(fullName('ana', 'Haversack')).toBe('Ana Haversack');
    expect(fullName('maria-clara', 'Silva')).toBe('Maria Clara Silva');
    expect(fullName('rui-haversack', 'Haversack')).toBe('Rui Haversack');
  });
});
