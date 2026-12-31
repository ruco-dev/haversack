import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AuditLog, auditDir, readAudit } from './log.js';

let root: string;
let clock: Date;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'haversack-audit-'));
  clock = new Date('2026-12-11T10:00:00.000Z');
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const logger = (): AuditLog => new AuditLog(root, { now: () => clock });

describe('AuditLog.record', () => {
  it('appends one JSON line per entry to the file of the month, privately', async () => {
    const log = logger();
    await log.record({
      event: 'tool',
      client: 'phone',
      tool: 'knowledge_get',
      path: 'knowledge/a.md',
      outcome: 'ok',
      ms: 12,
    });
    clock = new Date('2026-12-11T10:00:05.000Z');
    await log.record({ event: 'auth_failed', client: '-', outcome: 'unauthorized' });

    const file = join(auditDir(root), '2026-12.jsonl');
    const lines = (await readFile(file, 'utf8'))
      .trim()
      .split('\n')
      .map((l): unknown => JSON.parse(l));
    expect(lines).toEqual([
      {
        time: '2026-12-11T10:00:00.000Z',
        event: 'tool',
        client: 'phone',
        tool: 'knowledge_get',
        path: 'knowledge/a.md',
        outcome: 'ok',
        ms: 12,
      },
      {
        time: '2026-12-11T10:00:05.000Z',
        event: 'auth_failed',
        client: '-',
        outcome: 'unauthorized',
      },
    ]);
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect((await stat(auditDir(root))).mode & 0o777).toBe(0o700);
  });

  it('starts a new file each month', async () => {
    const log = logger();
    await log.record({ event: 'tool', client: 'a', outcome: 'ok' });
    clock = new Date('2027-01-02T00:00:00.000Z');
    await log.record({ event: 'tool', client: 'a', outcome: 'ok' });
    expect((await readdir(auditDir(root))).sort()).toEqual(['2026-12.jsonl', '2027-01.jsonl']);
  });

  it('cuts free text down to plain identifiers, so content cannot leak in', async () => {
    await logger().record({
      event: 'tool',
      client: 'phone user with spaces',
      tool: 'knowledge_search',
      outcome: 'Quero ir a Quioto: palavra-passe é 1234!',
      path: 'knowledge/Viagem ao Japão?.md',
      ms: 3.7,
    });
    const [entry] = await readAudit(root);
    expect(entry).toMatchObject({
      client: 'phone_user_with_spaces',
      outcome: 'Quero_ir_a_Quioto:_palavra-passe_1234_',
      path: 'knowledge/Viagem_ao_Jap_o_.md',
      ms: 4,
    });
    expect(JSON.stringify(entry)).not.toContain(' ');
  });

  it('limits the length of every field', async () => {
    await logger().record({
      event: 'tool',
      client: 'c'.repeat(500),
      outcome: 'o'.repeat(500),
      path: `knowledge/${'p'.repeat(500)}.md`,
    });
    const [entry] = await readAudit(root);
    expect(entry?.client.length).toBe(60);
    expect(entry?.outcome.length).toBe(60);
    expect(entry?.path?.length).toBe(200);
  });

  it('never throws: a failure goes to the callback', async () => {
    // `.haversack` is a file, so the folder cannot be created.
    await writeFile(join(root, '.haversack'), 'in the way');
    const errors: unknown[] = [];
    await expect(
      logger().record({ event: 'tool', client: 'a', outcome: 'ok' }, (error) => errors.push(error)),
    ).resolves.toBeUndefined();
    expect(errors).toHaveLength(1);
    await expect(
      logger().record({ event: 'tool', client: 'a', outcome: 'ok' }),
    ).resolves.toBeUndefined();
  });

  it('keeps lines whole when many are written at once', async () => {
    const log = logger();
    await Promise.all(
      Array.from({ length: 50 }, (_, n) =>
        log.record({ event: 'tool', client: `c${String(n)}`, outcome: 'ok' }),
      ),
    );
    expect(await readAudit(root, { last: 100 })).toHaveLength(50);
  });
});

describe('readAudit', () => {
  it('is empty when nothing was ever logged', async () => {
    expect(await readAudit(root)).toEqual([]);
  });

  it('returns the last N entries, oldest first, across months', async () => {
    const log = logger();
    for (const [day, client] of [
      ['2026-11-30T10:00:00Z', 'one'],
      ['2026-12-01T10:00:00Z', 'two'],
      ['2026-12-02T10:00:00Z', 'three'],
    ] as const) {
      clock = new Date(day);
      await log.record({ event: 'tool', client, outcome: 'ok' });
    }
    expect((await readAudit(root, { last: 2 })).map((e) => e.client)).toEqual(['two', 'three']);
    expect((await readAudit(root, { last: 10 })).map((e) => e.client)).toEqual([
      'one',
      'two',
      'three',
    ]);
  });

  it('filters by client before counting', async () => {
    const log = logger();
    for (const client of ['a', 'b', 'a', 'b', 'a']) {
      await log.record({ event: 'tool', client, outcome: 'ok' });
    }
    const only = await readAudit(root, { client: 'a', last: 2 });
    expect(only.map((e) => e.client)).toEqual(['a', 'a']);
  });

  it('skips damaged lines', async () => {
    await mkdir(auditDir(root), { recursive: true });
    await writeFile(
      join(auditDir(root), '2026-12.jsonl'),
      `not json\n${JSON.stringify({ time: 't', event: 'tool', client: 'ok', outcome: 'ok' })}\n{"half":\n`,
    );
    expect((await readAudit(root)).map((e) => e.client)).toEqual(['ok']);
  });
});
