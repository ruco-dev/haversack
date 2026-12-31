import { describe, expect, it } from 'vitest';
import {
  isAddressedToHaversack,
  SERVER_INSTRUCTIONS,
  stripAddress,
} from './server-instructions.js';

describe('server instructions', () => {
  it('tell the agent to search Haversack when addressed by name', () => {
    expect(SERVER_INSTRUCTIONS).toContain('"Haversack"');
    expect(SERVER_INSTRUCTIONS).toContain('knowledge_search');
  });

  it('know how voice dictation spells the name', () => {
    expect(SERVER_INSTRUCTIONS).toContain('have a sack');
  });

  it('stay short, since they are loaded into every conversation', () => {
    // ~1,500 characters ≈ 375 tokens. Raise deliberately, not by accident.
    expect(SERVER_INSTRUCTIONS.length).toBeLessThan(1_500);
  });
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
