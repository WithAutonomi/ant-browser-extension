/** Scheme prefix every Autonomi link starts with. */
export const ANT_LINK_PREFIX = "ant://";

/** Extension path under which the service worker serves Autonomi files with byte ranges. */
export const STREAM_PATH_PREFIX = "/ant/";

export const VIEWER_PAGE = "viewer.html";
export const OFFSCREEN_PAGE = "offscreen.html";
/** Streams a page's `<video src="ant://…">` from inside an extension frame. */
export const PLAYER_PAGE = "player.html";
export const WASM_PATH = "wasm/ant_core_bg.wasm";

/** Upper bound for an accepted link; a link that carries a manifest embeds DataMaps and can be long. */
export const MAX_LINK_LENGTH = 64 * 1024;

/** A public DataMap address is 32 bytes written as hex. */
export const ADDRESS_HEX_LENGTH = 64;

const MEBIBYTE = 1024 * 1024;
const KIBIBYTE = 1024;

/** Largest range one reader call may request; mirrors `SDK_LIMITS.maxRangeBytes`. */
export const MAX_READ_BYTES = 4 * MEBIBYTE;

/** Block size the service worker streams responses in; mirrors the SDK's media bridge. */
export const STREAM_BLOCK_BYTES = MEBIBYTE;

/** Leading bytes read when a file is opened, used to detect its type. */
export const SNIFF_BYTES = 4 * KIBIBYTE;

/** Head and tail read ahead for media, so a player's first two requests are cached. */
export const MEDIA_PRIME_HEAD_BYTES = MEBIBYTE;
export const MEDIA_PRIME_TAIL_BYTES = 64 * KIBIBYTE;

// A subsequent browser request can join the same in-flight SDK read.
export const BLOCK_TIMEOUT_MS = 240_000;
// Allow time for the response to cross both sandbox message ports.
export const SITE_QUESTION_TIMEOUT_MS = BLOCK_TIMEOUT_MS + 5_000;

export const MAX_OPEN_READERS = 12;
export const READER_SWEEP_INTERVAL_MS = 15_000;
/**
 * A file closes this long after its last read, unless a page is playing it.
 * One load makes several requests in quick succession (open, type detection,
 * then reads in blocks), and closing between them would look the file up
 * again for each.
 */
export const READER_LINGER_MS = 3_000;

/** The network client is closed after this long without open readers or requests, unless it stays connected. */
export const CLIENT_IDLE_MS = 10 * 60_000;
/** A client that stays connected and lost its connection, or failed to connect, tries again this often. */
export const RECONNECT_INTERVAL_MS = 60_000;

/** The bytes every `.ant` manifest starts with (ant-client ADR-0006). */
export const MANIFEST_MAGIC: readonly number[] = [0xc1, 0x41, 0x4e, 0x54];

/**
 * Largest manifest read as a website. The whole manifest is read to decide
 * what an address is, so this bounds that read; a larger file is shown as
 * the file it is.
 */
export const MAX_SITE_MANIFEST_BYTES = 16 * MEBIBYTE;

/** Websites kept decoded, so moving between their pages does not fetch the manifest again. */
export const MAX_CACHED_SITES = 16;

/** Website pages up to this size have their `ant://` links made to work; larger ones are served as they are. */
export const MAX_REWRITTEN_PAGE_BYTES = 4 * MEBIBYTE;

/** Parallel range reads used when a page resource is fetched whole. */
export const EMBED_READ_CONCURRENCY = 3;


/**
 * Page-resource reads run in the background, smallest file first. At most this
 * many run at once, and while smaller files are waiting a file larger than
 * `LARGE_FILE_BYTES` gets one read at a time, so a large video does not hold
 * up the images around it.
 */
export const MAX_BACKGROUND_READS = 6;
export const LARGE_FILE_BYTES = 8 * MEBIBYTE;
