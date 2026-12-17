export const GITHUB_DOCS_BRANCH = 'main';

const DOCS_BASE_URL = `https://github.com/khaldevmedia/obsidian-youtnote/blob/${GITHUB_DOCS_BRANCH}/docs`;

export const URI_SCHEME_GUIDE_URL = `${DOCS_BASE_URL}/uri-scheme-guide.md`;
export const V2_FILE_FORMAT_MIGRATION_URL = `${DOCS_BASE_URL}/v2-file-format-migration.md`;

/**
 * Self-hosted player shell used on iOS to work around Obsidian's built-in shell
 * (YouTube error 153). This is the default iOS playback path, not an option:
 * the address is fixed so users never have to configure anything.
 */
export const DEFAULT_IOS_SHELL_URL = 'https://aisahpa.github.io/obsidian-youtnote/ios-player-shell.html?sh=2';

/**
 * Sandbox flags for the self-hosted shell. It keeps scripts and its real https
 * origin (needed for the postMessage targetOrigin and YouTube's `origin`
 * parameter) but withholds top-level navigation, popups, modals, and forms.
 * Fullscreen is a Permissions Policy rather than a sandbox token; it is
 * delegated through the iframes' `allow`/`allowfullscreen` attributes.
 */
export const IOS_SHELL_SANDBOX = 'allow-scripts allow-same-origin';

/**
 * How long a load through the self-hosted shell may wait for the player to
 * report a usable state. The player can take several seconds to emit its first
 * infoDelivery on mobile networks; resolving sooner would unmute before the
 * delayed autoplay starts and let the video play on its own. After this timeout
 * the load is marked ready while staying muted until either the player reports
 * PLAYING or the user acts.
 */
export const VIDEO_LOAD_TIMEOUT_MS = 15000;

/** Direct YouTube embeds keep the original, shorter load timeout. */
export const DIRECT_VIDEO_LOAD_TIMEOUT_MS = 5000;
