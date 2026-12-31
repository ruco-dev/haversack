import type { ServiceSpec } from './launchd.js';
/** Name of the unit in systemd. */
export declare const UNIT_NAME = "haversack.service";
/** Where the user's units live. */
export declare function unitPath(home: string): string;
/**
 * `systemd` gives user services a short PATH, and a sync needs `git`: the service is given the
 * usual places for user-installed tools and the system ones.
 */
export declare function servicePath(home: string): string;
/**
 * Quotes one word of an `ExecStart=` line. systemd splits on spaces, understands `\` and `"`
 * inside quotes, and treats `%` as the start of a specifier (`%%` is a literal percent sign).
 */
export declare function quoteWord(word: string): string;
/** The command the unit runs. */
export declare function execStart(spec: ServiceSpec): string;
/** The unit file that describes the service. */
export declare function buildUnit(spec: ServiceSpec): string;
/** What `systemctl --user show` says about the unit. */
export interface SystemdState {
    readonly state: string;
    readonly pid?: number;
}
/**
 * Reads the output of `systemctl --user show -p ActiveState -p SubState -p MainPID <unit>`.
 * The state is the sub-state when there is one (`running`, `dead`, `failed`), like launchd's.
 */
export declare function parseSystemctlShow(output: string): SystemdState;
