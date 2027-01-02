/** Where the settings live, relative to the repository. */
export declare const SETTINGS_PATH = "config/settings.yaml";
/** The surname personas carry. */
export interface PersonaSettings {
    readonly surname: string;
    /** Other spellings voice dictation produces for the surname. Never sent to agents. */
    readonly heardAs: readonly string[];
}
/** The settings, plus what was wrong with the file. */
export interface Settings {
    readonly personas: PersonaSettings;
    /** One line for each value that was ignored. Empty when everything could be used. */
    readonly problems: readonly string[];
}
export declare const DEFAULT_PERSONA_SETTINGS: PersonaSettings;
/** Reads the settings of the repository at `root`. A missing file means the defaults. */
export declare function loadSettings(root: string): Promise<Settings>;
