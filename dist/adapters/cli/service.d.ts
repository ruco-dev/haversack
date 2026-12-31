import { type CliContext, type ExitCode } from './commands.js';
/** What a `launchctl` call returned. */
export interface LaunchctlResult {
    readonly code: number;
    readonly stdout: string;
    readonly stderr: string;
}
/** Everything the service commands take from the system. */
export interface ServiceDeps {
    readonly platform: NodeJS.Platform;
    /** The numeric id of the user: launchd addresses a user's agents as `gui/<uid>`. */
    readonly uid: number;
    readonly home: string;
    readonly nodePath: string;
    /** The compiled `haversack` entry point the service will run. */
    readonly scriptPath: string;
    readonly launchctl: (args: readonly string[]) => Promise<LaunchctlResult>;
    /** `systemctl --user <args>` on Linux. Optional: tests for macOS do not need it. */
    readonly systemctl?: (args: readonly string[]) => Promise<LaunchctlResult>;
    readonly sleep: (ms: number) => Promise<void>;
}
/** The dependencies for the real system. */
export declare function systemServiceDeps(): Promise<ServiceDeps>;
/** `haversack service install|uninstall|status` */
export declare function serviceCommand(args: readonly string[], ctx: CliContext, deps?: ServiceDeps): Promise<ExitCode>;
