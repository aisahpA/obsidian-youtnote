import { describe, expect, it } from 'vitest';
import { parsePastedTranscript, parsePasteTimestampToken } from './transcriptPaste';

describe('parsePasteTimestampToken', () => {
    it('parses supported clock forms and fractions', () => {
        expect(parsePasteTimestampToken('0:05')).toBe(5_000);
        expect(parsePasteTimestampToken('00:05.5')).toBe(5_500);
        expect(parsePasteTimestampToken('00:05,50')).toBe(5_500);
        expect(parsePasteTimestampToken('1:02:03.004')).toBe(3_723_004);
        expect(parsePasteTimestampToken('01:02:03,400')).toBe(3_723_400);
    });

    it('rejects malformed or out-of-range values', () => {
        expect(parsePasteTimestampToken('')).toBeNull();
        expect(parsePasteTimestampToken('00:60')).toBeNull();
        expect(parsePasteTimestampToken('00:00:60')).toBeNull();
        expect(parsePasteTimestampToken('00:00:001')).toBeNull();
        expect(parsePasteTimestampToken('1:2')).toBeNull();
        expect(parsePasteTimestampToken('hello')).toBeNull();
    });
});

describe('parsePastedTranscript', () => {
    it('ignores text without a leading timestamp', () => {
        expect(parsePastedTranscript('hello\nworld')).toEqual([]);
        expect(parsePastedTranscript('hello 0:00\n00:00Hello\n00:00:001 broken\n12:60 invalid')).toEqual([]);
    });

    it('parses line formats, wrappers and separators, then sorts by start', () => {
        const entries = parsePastedTranscript([
            '- `0:00` hello',
            '* **0:05** world',
            '> [1:02] later',
            '(00:10) paren',
            '【00:15】 bracket',
            '00:20 - dash',
            '00:25：colon',
            '00:30|pipe',
        ].join('\n'));

        expect(entries).toEqual([
            { startMs: 0, text: 'hello' },
            { startMs: 5_000, text: 'world' },
            { startMs: 10_000, text: 'paren' },
            { startMs: 15_000, text: 'bracket' },
            { startMs: 20_000, text: 'dash' },
            { startMs: 25_000, text: 'colon' },
            { startMs: 30_000, text: 'pipe' },
            { startMs: 62_000, text: 'later' },
        ]);
    });

    it('parses fractional and hour-long timestamps', () => {
        const entries = parsePastedTranscript([
            '0:00.5 half',
            '00:01,250 comma',
            '1:02:03.4 long',
        ].join('\n'));

        expect(entries).toEqual([
            { startMs: 500, text: 'half' },
            { startMs: 1_250, text: 'comma' },
            { startMs: 3_723_400, text: 'long' },
        ]);
    });

    it('attaches following lines to a standalone timestamp', () => {
        const entries = parsePastedTranscript([
            '0:00',
            'first line',
            'second line',
            '',
            '0:05',
            'next',
            '0:06',
        ].join('\n'));

        expect(entries).toEqual([
            { startMs: 0, text: 'first line second line' },
            { startMs: 5_000, text: 'next' },
        ]);
    });

    it('does not invent a duration for line-format captions', () => {
        const entries = parsePastedTranscript('0:00 first\n0:05 second');
        expect(entries).toHaveLength(2);
        expect(entries[0].durationMs).toBeUndefined();
        expect(entries[1].durationMs).toBeUndefined();
    });

    it('fills only the final line-format caption from a known local duration', () => {
        const entries = parsePastedTranscript('0:00 first\n0:05 second', { videoDurationMs: 10_000 });
        expect(entries[0].durationMs).toBeUndefined();
        expect(entries[1].durationMs).toBe(5_000);

        const tooShort = parsePastedTranscript('0:00 first\n0:05 second', { videoDurationMs: 3_000 });
        expect(tooShort[1].durationMs).toBeUndefined();
    });

    it('parses SRT cue blocks with their own end times', () => {
        const entries = parsePastedTranscript([
            '1',
            '00:00:01,000 --> 00:00:04,500',
            'Hello',
            'world',
            '',
            '2',
            '00:00:05,000 --> 00:00:07,000',
            '<i>Next</i>',
        ].join('\n'));

        expect(entries).toEqual([
            { startMs: 1_000, durationMs: 3_500, text: 'Hello world' },
            { startMs: 5_000, durationMs: 2_000, text: '<i>Next</i>' },
        ]);
    });

    it('parses VTT cue blocks with short timestamps and cue settings', () => {
        const entries = parsePastedTranscript([
            'WEBVTT',
            '',
            'NOTE ignored',
            '',
            'cue-1',
            '00:01.000 --> 00:03.500 align:start position:0%',
            'First cue',
            'second line',
            '',
            '00:04.000 --> 00:05.000',
            'Second cue',
        ].join('\n'));

        expect(entries).toEqual([
            { startMs: 1_000, durationMs: 2_500, text: 'First cue second line' },
            { startMs: 4_000, durationMs: 1_000, text: 'Second cue' },
        ]);
    });

    it('keeps a cue whose end time is not after its start without a duration', () => {
        const entries = parsePastedTranscript('00:00 --> 00:00\nsame moment');
        expect(entries).toEqual([{ startMs: 0, text: 'same moment' }]);
    });

    it('does not parse a timing line as a line-format caption', () => {
        expect(parsePastedTranscript('00:00 --> 00:05')).toEqual([]);
    });

    it('handles a BOM and CRLF line endings', () => {
        const entries = parsePastedTranscript('\uFEFF0:00 first\r\n0:05 second\r\n');
        expect(entries).toEqual([
            { startMs: 0, text: 'first' },
            { startMs: 5_000, text: 'second' },
        ]);
    });
});
