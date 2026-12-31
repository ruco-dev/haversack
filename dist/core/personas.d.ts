/** A persona as read from disk. */
export interface Persona {
    readonly name: string;
    readonly path: string;
    readonly text: string;
}
/** The names of the personas in the repository, sorted. A missing folder means none. */
export declare function listPersonas(root: string): Promise<string[]>;
/**
 * Reads a persona by name, ignoring case and accents ("Maria" finds `maria.md`).
 *
 * Only names returned by {@link listPersonas} are ever opened, so the input cannot be used to
 * reach another file.
 *
 * @returns the persona, or `null` when there is none with that name
 */
export declare function readPersona(root: string, name: string): Promise<Persona | null>;
