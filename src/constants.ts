export const GITHUB_DOCS_BRANCH = 'main';

const DOCS_BASE_URL = `https://github.com/khaldevmedia/obsidian-youtnote/blob/${GITHUB_DOCS_BRANCH}/docs`;

export const URI_SCHEME_GUIDE_URL = `${DOCS_BASE_URL}/uri-scheme-guide.md`;
export const V2_FILE_FORMAT_MIGRATION_URL = `${DOCS_BASE_URL}/v2-file-format-migration.md`;

/**
 * Self-hosted player shell used on iOS to work around Obsidian's built-in shell
 * (YouTube error 153). This is the default iOS playback path, not an option:
 * the address is fixed so users never have to configure anything.
 */
export const DEFAULT_IOS_SHELL_URL = 'https://aisahpa.github.io/obsidian-youtnote/ios-player-shell.html';
