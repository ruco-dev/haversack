#!/usr/bin/env node
import { type CliContext, type ExitCode } from './commands.js';
/** Builds the help text. Exported for testing. */
export declare function helpText(): string;
/**
 * Runs the CLI and returns the process exit code.
 *
 * @param args The arguments after `haversack`.
 * @param context Overrides for the surroundings; the defaults are the real process.
 */
export declare function run(args: readonly string[], context?: Partial<CliContext>): Promise<ExitCode>;
