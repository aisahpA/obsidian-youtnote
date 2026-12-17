import type { TranscriptEntry } from './types';

export interface ParseTranscriptPasteOptions {
    /** Known local video duration. Used only to give the final line-format caption an end time. */
    videoDurationMs?: number;
}

const TIMESTAMP_TOKEN_SOURCE = String.raw`(?:\d{1,3}:)?\d{1,2}:\d{2}(?:[.,]\d{1,3})?`;
const CUE_TIMING_LINE = new RegExp(
    String.raw`^\s*(${TIMESTAMP_TOKEN_SOURCE})\s*-->\s*(${TIMESTAMP_TOKEN_SOURCE})(?:\s+.*)?\s*$`
);
const PLAIN_TIMESTAMP_LINE = new RegExp(String.raw`^(${TIMESTAMP_TOKEN_SOURCE})(.*)$`);
const WRAPPED_TIMESTAMP_PATTERNS: RegExp[] = [
    /^`([^`]+)`(.*)$/,
    /^\[([^\]]+)\](.*)$/,
    /^\(([^)]+)\)(.*)$/,
    /^【([^】]+)】(.*)$/,
    /^\*\*([^*]+)\*\*(.*)$/,
];

/** Parses one timestamp token, or returns null when it is not a supported clock value. */
export function parsePasteTimestampToken(token: string): number | null {
    const match = /^(?:(\d{1,3}):)?(\d{1,2}):(\d{2})(?:[.,](\d{1,3}))?$/.exec(token.trim());
    if (!match) return null;

    const hours = match[1] === undefined ? 0 : Number(match[1]);
    const minutes = Number(match[2]);
    const seconds = Number(match[3]);
    if (minutes > 59 || seconds > 59) return null;

    const milliseconds = match[4] === undefined
        ? 0
        : Number(match[4].padEnd(3, '0'));
    const total = ((hours * 60 + minutes) * 60 + seconds) * 1000 + milliseconds;
    return Number.isSafeInteger(total) ? total : null;
}

interface CueTiming {
    startMs: number;
    durationMs?: number;
}

function parseCueTimingLine(line: string): CueTiming | null {
    const match = CUE_TIMING_LINE.exec(line);
    if (!match) return null;
    const startMs = parsePasteTimestampToken(match[1]);
    const endMs = parsePasteTimestampToken(match[2]);
    if (startMs === null || endMs === null) return null;
    if (endMs > startMs) {
        return { startMs, durationMs: endMs - startMs };
    }
    return { startMs };
}

/** Removes Markdown quote/list prefixes that wrap a pasted caption timestamp. */
function stripListPrefix(line: string): string {
    let rest = line.trim();
    while (true) {
        const match = /^(?:>\s*|[-*+]\s+|\d+[.)]\s+)/.exec(rest);
        if (!match) return rest;
        rest = rest.slice(match[0].length);
    }
}

/** Removes the optional separator between a timestamp and its caption text. */
function stripLeadingSeparator(text: string): string {
    const trimmed = text.trimStart();
    if (trimmed === '') return '';
    const first = trimmed[0];
    if (first === ':' || first === '：' || first === '-' || first === '—' || first === '|') {
        return trimmed.slice(1).trimStart();
    }
    return trimmed;
}

interface ParsedTimestampLine {
    startMs: number;
    text: string;
}

function parseTimestampLine(rawLine: string): ParsedTimestampLine | null {
    const line = stripListPrefix(rawLine);

    for (const pattern of WRAPPED_TIMESTAMP_PATTERNS) {
        const match = pattern.exec(line);
        if (!match) continue;
        const startMs = parsePasteTimestampToken(match[1]);
        if (startMs === null) return null;
        return { startMs, text: stripLeadingSeparator(match[2]) };
    }

    const plain = PLAIN_TIMESTAMP_LINE.exec(line);
    if (!plain) return null;
    const startMs = parsePasteTimestampToken(plain[1]);
    if (startMs === null) return null;

    const rest = plain[2];
    if (rest === '') return { startMs, text: '' };

    const first = rest[0];
    if (first >= '0' && first <= '9') return null;
    if (first === '.' || first === ',') return null;

    if (first === ':' || first === '：') {
        // "00:00:001" is a malformed timestamp, not "00:00" followed by a separator.
        if (rest.length > 1 && rest[1] >= '0' && rest[1] <= '9') return null;
    } else if (!/\s/.test(first) && first !== '-' && first !== '—' && first !== '|') {
        return null;
    }

    return { startMs, text: stripLeadingSeparator(rest) };
}

function createEntry(startMs: number, text: string, durationMs?: number): TranscriptEntry {
    if (durationMs === undefined) {
        return { startMs, text };
    }
    return { startMs, text, durationMs };
}

/**
 * Parses pasted captions in the common line formats and SRT/VTT cue blocks.
 * Lines without a leading timestamp are ignored; entries are returned in start order.
 */
export function parsePastedTranscript(
    input: string,
    options?: ParseTranscriptPasteOptions,
): TranscriptEntry[] {
    const lines = input
        .replace(/^\uFEFF/, '')
        .replace(/\r\n?/g, '\n')
        .split('\n');
    const entries: TranscriptEntry[] = [];
    let index = 0;

    while (index < lines.length) {
        const line = lines[index];
        const cueTiming = parseCueTimingLine(line);

        if (cueTiming) {
            const cueText: string[] = [];
            let cursor = index + 1;
            while (cursor < lines.length) {
                const nextLine = lines[cursor];
                const trimmed = nextLine.trim();
                if (trimmed === '') break;
                if (parseCueTimingLine(nextLine)) break;
                // An SRT cue number immediately before the next timing line is not caption text.
                if (/^\d+$/.test(trimmed) && cursor + 1 < lines.length && parseCueTimingLine(lines[cursor + 1])) {
                    break;
                }
                cueText.push(trimmed);
                cursor++;
            }
            if (cueText.length > 0) {
                entries.push(createEntry(cueTiming.startMs, cueText.join(' '), cueTiming.durationMs));
            }
            index = cursor;
            continue;
        }

        const parsed = parseTimestampLine(line);
        if (!parsed) {
            index++;
            continue;
        }

        if (parsed.text !== '') {
            entries.push(createEntry(parsed.startMs, parsed.text));
            index++;
            continue;
        }

        // A timestamp on its own line takes the following lines as its text,
        // stopping at a blank line or at the next timestamp/cue.
        const textLines: string[] = [];
        let cursor = index + 1;
        while (cursor < lines.length) {
            const nextLine = lines[cursor];
            const trimmed = nextLine.trim();
            if (trimmed === '') break;
            if (parseTimestampLine(nextLine) || parseCueTimingLine(nextLine)) break;
            textLines.push(trimmed);
            cursor++;
        }
        if (textLines.length > 0) {
            entries.push(createEntry(parsed.startMs, textLines.join(' ')));
        }
        index = cursor;
    }

    entries.sort((a, b) => a.startMs - b.startMs);

    if (options?.videoDurationMs !== undefined && Number.isFinite(options.videoDurationMs)) {
        const last = entries[entries.length - 1];
        if (last && last.durationMs === undefined) {
            const remaining = Math.round(options.videoDurationMs - last.startMs);
            if (remaining > 0 && Number.isSafeInteger(remaining)) {
                last.durationMs = remaining;
            }
        }
    }

    return entries;
}
