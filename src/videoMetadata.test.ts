import { beforeEach, describe, expect, it, vi } from 'vitest';
import { requestUrl } from 'obsidian';
import { fetchVideoMetadata, parseYtInitialPlayerResponse } from './videoMetadata';

vi.mock('obsidian', () => ({ requestUrl: vi.fn() }));

const YT_ID = 'I7zvCSGMkoc';
const URL = `https://www.youtube.com/watch?v=${YT_ID}`;

interface StubResponse {
    status: number;
    json?: unknown;
    text?: string;
}

let responses: StubResponse[];

function queue(...items: StubResponse[]): void {
    responses = items;
}

function watchHtml(options: {
    status: string;
    playableInEmbed: boolean;
    title?: string;
    lengthSeconds?: string;
    videoId?: string;
}): string {
    const response = {
        videoDetails: {
            videoId: options.videoId ?? YT_ID,
            title: options.title ?? 'Stanford CS193T Lecture 1',
            lengthSeconds: options.lengthSeconds ?? '4361',
        },
        playabilityStatus: {
            status: options.status,
            playableInEmbed: options.playableInEmbed,
        },
    };
    return `<html><script>var ytInitialPlayerResponse = ${JSON.stringify(response)};</script></html>`;
}

describe('fetchVideoMetadata', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        responses = [];
        // Mirror Obsidian's requestUrl: 400+ throw unless throw: false is set.
        vi.mocked(requestUrl).mockImplementation((options) => {
            const param = typeof options === 'string' ? { url: options } : options;
            const next = responses.shift();
            if (!next) return Promise.reject(new Error('Unexpected requestUrl call')) as never;
            if (next.status >= 400 && param.throw !== false) {
                return Promise.reject(new Error(`Request failed, status ${next.status}`)) as never;
            }
            return Promise.resolve({
                status: next.status,
                json: next.json ?? {},
                text: next.text ?? '',
            }) as never;
        });
        vi.stubGlobal('window', {
            setTimeout: vi.fn(() => 0),
            clearTimeout: vi.fn(),
        });
    });

    it('accepts oEmbed 200 as an embeddable video', async () => {
        queue({ status: 200, json: { title: 'Normal video', thumbnail_url: 'https://i.ytimg.com/vi/x/hqdefault.jpg' } });

        const metadata = await fetchVideoMetadata(URL);
        expect(metadata).toEqual({
            title: 'Normal video',
            thumbnail: 'https://i.ytimg.com/vi/x/hqdefault.jpg',
            durationSec: 0,
            embedDisabled: false,
        });
        expect(requestUrl).toHaveBeenCalledTimes(1);
        expect(requestUrl).toHaveBeenCalledWith({
            url: `https://www.youtube.com/oembed?url=${encodeURIComponent(URL)}&format=json`,
            throw: false,
        });
    });

    it('falls back to the watch page for public videos with embedding disabled', async () => {
        queue({ status: 401 }, { status: 200, text: watchHtml({ status: 'OK', playableInEmbed: false }) });

        const metadata = await fetchVideoMetadata(URL);
        expect(metadata).toEqual({
            title: 'Stanford CS193T Lecture 1',
            thumbnail: `https://i.ytimg.com/vi/${YT_ID}/hqdefault.jpg`,
            durationSec: 4361,
            embedDisabled: true,
        });
        expect(requestUrl).toHaveBeenNthCalledWith(1, {
            url: `https://www.youtube.com/oembed?url=${encodeURIComponent(URL)}&format=json`,
            throw: false,
        });
        expect(requestUrl).toHaveBeenNthCalledWith(2, { url: URL, throw: false });
    });

    it('still rejects private, deleted or unavailable videos', async () => {
        for (const playability of ['LOGIN_REQUIRED', 'UNPLAYABLE', 'ERROR']) {
            vi.clearAllMocks();
            queue({ status: 401 }, { status: 200, text: watchHtml({ status: playability, playableInEmbed: false }) });
            await expect(fetchVideoMetadata(URL)).rejects.toThrow('Video not found or unavailable');
        }
    });

    it('rejects a watch page that does not confirm embedding is disabled', async () => {
        queue({ status: 401 }, { status: 200, text: watchHtml({ status: 'OK', playableInEmbed: true }) });
        await expect(fetchVideoMetadata(URL)).rejects.toThrow('Video not found or unavailable');
    });

    it('rejects a watch page without an initial player response', async () => {
        queue({ status: 401 }, { status: 200, text: '<html><body>consent page</body></html>' });
        await expect(fetchVideoMetadata(URL)).rejects.toThrow('Video not found or unavailable');
    });

    it('rejects a failing watch page without leaking the raw HTTP error', async () => {
        queue({ status: 401 }, { status: 500 });
        await expect(fetchVideoMetadata(URL)).rejects.toThrow('Video not found or unavailable');
    });
});

describe('parseYtInitialPlayerResponse', () => {
    it('handles braces inside JSON strings', () => {
        const title = 'LLMs {Tokens} & Hallucination';
        const html = watchHtml({ status: 'OK', playableInEmbed: false, title });
        expect(parseYtInitialPlayerResponse(html)?.videoDetails?.title).toBe(title);
    });

    it('returns null for malformed JSON', () => {
        expect(parseYtInitialPlayerResponse('var ytInitialPlayerResponse = {"status": OOPS};')).toBeNull();
    });
});
