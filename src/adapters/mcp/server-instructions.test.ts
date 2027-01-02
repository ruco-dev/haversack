import { describe, expect, it } from 'vitest';
import { isAddressedToHaversack, serverInstructions, stripAddress } from './server-instructions.js';

describe('server instructions', () => {
  const instructions = serverInstructions('Haversack');

  it('tell the agent to search Haversack when addressed by name', () => {
    expect(instructions).toContain('"Haversack"');
    expect(instructions).toContain('knowledge_search');
  });

  it('know how voice dictation spells the name', () => {
    expect(instructions).toContain('have a sack');
  });

  it('say how to call a persona by full name, with the surname in use', () => {
    expect(serverInstructions('Silva')).toContain('"<name> Silva"');
    expect(instructions).toContain("user's own message");
    expect(instructions).toContain('calls nobody');
  });

  it.each(['Haversack', 'x'.repeat(30)])(
    'stay short with the surname %s, since they are loaded into every conversation',
    (surname) => {
      // ~1,500 characters ≈ 375 tokens. Raise deliberately, not by accident.
      expect(serverInstructions(surname).length).toBeLessThan(1_500);
    },
  );
});

describe('addressing Haversack', () => {
  it.each([
    ['Haversack, where is the place I was planning to travel next year?', true],
    ['haversack: what did I decide about storage?', true],
    ['Hey Haversack what are my tasks', true],
    ['Squire, onde está a minha viagem?', true],
    ['hey Esquire what are my tasks', true],
    ['Have a sack, onde está a minha viagem?', true],
    ['hey haver sack what are my tasks', true],
    ['Where is the place I was planning to travel?', false],
    ['Tell me about haversack architecture', false],
  ])('%s → %s', (message, expected) => {
    expect(isAddressedToHaversack(message)).toBe(expected);
  });

  it('strips the address and keeps the question', () => {
    expect(stripAddress('Haversack, where is the place I was planning to travel next year?')).toBe(
      'where is the place I was planning to travel next year?',
    );
  });

  it('leaves messages that do not address Haversack unchanged', () => {
    expect(stripAddress('Tell me about haversack architecture')).toBe(
      'Tell me about haversack architecture',
    );
  });
});
