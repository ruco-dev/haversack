import type { PersonaSettings } from './settings.js';
/** A persona as read from disk. */
export interface Persona {
    readonly name: string;
    readonly path: string;
    readonly text: string;
}
/** The names of the personas in the repository, sorted. A missing folder means none. */
export declare function listPersonas(root: string): Promise<string[]>;
/**
 * Every way the surname may arrive: as written, as dictation spells it, and, while the surname
 * is the product's name, every spelling known for the product.
 */
export declare function surnameSpellings({ surname, heardAs }: PersonaSettings): readonly string[];
/** The name a persona introduces itself with: file `maria-clara` → "Maria Clara <surname>". */
export declare function fullName(name: string, surname: string): string;
/**
 * Reads a persona by first or full name, ignoring case and accents ("Maria" finds `maria.md`).
 *
 * An exact match with a file name wins; otherwise a trailing surname is removed and the rest is
 * matched again. Only names returned by {@link listPersonas} are ever opened, so the input cannot
 * be used to reach another file.
 *
 * @param surnames the spellings of the surname, from {@link surnameSpellings}
 * @returns the persona, or `null` when there is none with that name
 */
export declare function readPersona(root: string, name: string, surnames?: readonly string[]): Promise<Persona | null>;
