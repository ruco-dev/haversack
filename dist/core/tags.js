/**
 * Tag standardisation for documents written by agents.
 *
 * Documents are organised by tags, not by folders, so the vocabulary has to stay small. The
 * rules that code can check are applied here; "singular" and "Portuguese" are asked of the
 * agent in the server instructions and tool descriptions.
 */
/** The most tags a document written by an agent may carry. */
export const MAX_TAGS = 5;
/** Lower case, no accents, words joined by "-". Folder-like "/" becomes "-" too. */
export function normalizeTag(tag) {
    return tag
        .normalize('NFD')
        .replace(/\p{M}/gu, '') // drop the accents separated by NFD
        .toLowerCase()
        .replace(/[^\p{L}\p{N}_]+/gu, '-')
        .replace(/^-+|-+$/g, '');
}
/** Spellings that count as the same tag: singular and the common Portuguese plurals. */
function variants(key) {
    const found = [key, `${key}s`];
    if (key.length > 3 && key.endsWith('s'))
        found.push(key.slice(0, -1));
    if (key.endsWith('m'))
        found.push(`${key.slice(0, -1)}ns`); // viagem → viagens
    if (key.endsWith('ns'))
        found.push(`${key.slice(0, -2)}m`);
    if (key.endsWith('ao'))
        found.push(`${key.slice(0, -2)}oes`); // decisao → decisoes
    if (key.endsWith('oes'))
        found.push(`${key.slice(0, -3)}ao`);
    return found;
}
/**
 * Normalises the tags and reuses the spelling already in the repository when one matches.
 *
 * @param tags what the agent asked for
 * @param existing tags in use, most used first (so the most common spelling wins)
 * @returns the tags to store, without duplicates or empty values
 */
export function standardizeTags(tags, existing) {
    const result = tags.map((tag) => {
        const key = normalizeTag(tag);
        // An exact match (ignoring case and accents) wins over a singular/plural one.
        const same = existing.find((known) => normalizeTag(known) === key);
        return same ?? existing.find((known) => variants(key).includes(normalizeTag(known))) ?? key;
    });
    return [...new Set(result.filter((tag) => tag !== ''))];
}
//# sourceMappingURL=tags.js.map