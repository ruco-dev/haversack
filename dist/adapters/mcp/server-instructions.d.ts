/**
 * Text sent to every client in the MCP `initialize` result (the server `instructions` field,
 * spec §7.5). Hosts like Claude show it to the model, so this is how a message such as
 * "Haversack, where is my next trip?" makes the agent reach for the Haversack tools, and how a
 * persona's full name calls it (`persona-full-names.md` §4.6).
 *
 * Kept short on purpose: it is loaded into every conversation's context. It describes when to
 * use Haversack; it never asks the agent to bypass its own host's policies (spec §9.4).
 *
 * @param surname the surname personas carry, already checked by `loadSettings`
 */
export declare function serverInstructions(surname: string): string;
/**
 * Removes a leading "Haversack," style address from a user message.
 *
 * @example stripAddress("Haversack, where is my trip?") === "where is my trip?"
 * @returns the remaining question, or the original text when it does not address Haversack.
 */
export declare function stripAddress(message: string): string;
/** True when the message starts by addressing Haversack by name. */
export declare function isAddressedToHaversack(message: string): boolean;
