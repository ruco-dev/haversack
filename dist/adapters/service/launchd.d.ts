/** Name of the agent in launchd. */
export declare const SERVICE_LABEL = "dev.haversack";
/** Where the agent's property list lives. */
export declare function plistPath(home: string): string;
/** Where the agent's output goes. */
export declare function logDir(home: string): string;
/** What the service needs to be described. */
export interface ServiceSpec {
    /** Absolute path of `node`. */
    readonly nodePath: string;
    /** Absolute path of the compiled `haversack` entry point. */
    readonly scriptPath: string;
    /** The repository to serve. */
    readonly repo: string;
    readonly port: number;
    readonly publicHosts: readonly string[];
    readonly home: string;
}
/**
 * `launchd` starts agents with an almost empty PATH, and a sync needs `git`: so the service
 * is given the usual places for Homebrew and the system tools.
 */
export declare const SERVICE_PATH = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin";
/** The command the agent runs, one argument per entry. */
export declare function programArguments(spec: ServiceSpec): string[];
/** The property list that describes the agent. */
export declare function buildPlist(spec: ServiceSpec): string;
/**
 * A path to `node` that survives upgrades. Homebrew's real path contains the version
 * (`Cellar/node/25.1.0/bin/node`), which disappears on `brew upgrade`; its `bin/node` link does
 * not. The link is used when it leads to the very same file.
 */
export declare function stableNodePath(execPath: string, candidates?: readonly string[]): Promise<string>;
/** What `launchctl print` says about the agent. */
export interface LaunchdState {
    readonly state: string;
    readonly pid?: number;
}
/** Reads the output of `launchctl print gui/<uid>/<label>`. */
export declare function parseLaunchctlPrint(output: string): LaunchdState;
