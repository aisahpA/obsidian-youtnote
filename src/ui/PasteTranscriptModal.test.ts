import { describe, expect, it, vi } from 'vitest';
import type { App } from 'obsidian';
import { PasteTranscriptModal } from './PasteTranscriptModal';
import type { TranscriptEntry } from '../types';

const { fakeEl } = vi.hoisted(() => {
    interface FakeEl {
        tag: string;
        cls: string;
        text: string;
        value: string;
        disabled: boolean;
        children: FakeEl[];
        listeners: Record<string, () => void>;
        empty(): void;
        addClass(cls: string): void;
        createDiv(options?: { cls?: string; text?: string }): FakeEl;
        createEl(tag: string, options?: { text?: string; cls?: string; attr?: Record<string, string> }): FakeEl;
        createSpan(options?: { text?: string; cls?: string }): FakeEl;
        setText(text: string): void;
        addEventListener(type: string, handler: () => void): void;
        focus(): void;
        click(): void;
        findByCls(cls: string): FakeEl | null;
    }
    function fakeEl(): FakeEl {
        const el: FakeEl = {
            tag: 'div',
            cls: '',
            text: '',
            value: '',
            disabled: false,
            children: [],
            listeners: {},
            empty() {
                el.children = [];
            },
            addClass(cls) {
                el.cls = el.cls ? `${el.cls} ${cls}` : cls;
            },
            createDiv(options) {
                const child = fakeEl();
                child.cls = options?.cls ?? '';
                if (options?.text !== undefined) child.text = options.text;
                el.children.push(child);
                return child;
            },
            createEl(tag, options) {
                const child = fakeEl();
                child.tag = tag;
                child.text = options?.text ?? '';
                child.cls = options?.cls ?? '';
                el.children.push(child);
                return child;
            },
            createSpan(options) {
                const child = fakeEl();
                child.tag = 'span';
                child.text = options?.text ?? '';
                child.cls = options?.cls ?? '';
                el.children.push(child);
                return child;
            },
            setText(text) {
                el.text = text;
            },
            addEventListener(type, handler) {
                el.listeners[type] = handler;
            },
            focus() {},
            click() {
                el.listeners.click?.();
            },
            findByCls(cls) {
                for (const child of el.children) {
                    if (child.cls.includes(cls)) return child;
                    const nested = child.findByCls(cls);
                    if (nested) return nested;
                }
                return null;
            },
        };
        return el;
    }
    return { fakeEl };
});

vi.mock('obsidian', () => {
    class FakeModal {
        contentEl = fakeEl();
        isOpen = false;
        constructor(public app: unknown) {}
        open(): void {
            this.isOpen = true;
            this.onOpen();
        }
        close(): void {
            if (!this.isOpen) return;
            this.isOpen = false;
            this.onClose();
        }
        onOpen(): void {}
        onClose(): void {}
    }
    return {
        Modal: FakeModal,
        App: class {},
        Component: class {},
        TFile: class {},
        Notice: class {},
    };
});

function unsafeCast<T>(value: unknown): T {
    return value as T;
}

const app = unsafeCast<App>({});

type ModalElement = ReturnType<typeof fakeEl>;

function openModal(options: { existingCount?: number; videoDurationMs?: number } = {}) {
    const onSubmit = vi.fn<(entries: TranscriptEntry[]) => void>();
    const modal = new PasteTranscriptModal(
        app,
        options.existingCount ?? 0,
        options.videoDurationMs,
        onSubmit,
    );
    modal.open();
    const contentEl = unsafeCast<ModalElement>(modal.contentEl);
    const textarea = unsafeCast<ModalElement>(contentEl.findByCls('youtnote-plugin__paste-transcript-input'));
    const preview = contentEl.findByCls('youtnote-plugin__paste-transcript-preview')!;
    const warning = contentEl.findByCls('youtnote-plugin__paste-transcript-warning');
    const buttons = contentEl.children.find(child => child.cls.includes('youtnote-plugin__base-modal-buttons'))!.children;
    const cancelButton = buttons.find(button => button.text === 'Cancel')!;
    const submitButton = buttons.find(button => button.text === 'Replace' || button.text === 'Import')!;

    const type = (value: string) => {
        textarea.value = value;
        textarea.listeners.input();
    };

    return { contentEl, textarea, preview, warning, cancelButton, submitButton, type, onSubmit };
}

describe('PasteTranscriptModal', () => {
    it('disables import until a caption can be parsed', () => {
        const { textarea, preview, submitButton, type, onSubmit } = openModal();
        expect(submitButton.text).toBe('Import');
        expect(submitButton.disabled).toBe(true);
        expect(preview.text).toBe('Paste captions to see a preview.');
        expect(textarea.cls).toContain('youtnote-plugin__paste-transcript-input');

        type('no timestamps here');
        expect(submitButton.disabled).toBe(true);
        expect(preview.text).toContain('No timestamped captions found.');
        submitButton.click();
        expect(onSubmit).not.toHaveBeenCalled();

        type('0:00 hello');
        expect(submitButton.disabled).toBe(false);
        expect(preview.children.some(child => child.text === '1 caption ready')).toBe(true);
        const row = preview.children.find(child => child.cls.includes('paste-transcript-row'));
        expect(row?.children[1]?.text).toBe('hello');
    });

    it('previews the first three captions and stops at three', () => {
        const { preview, type } = openModal();
        type([
            '0:00 one',
            '0:01 two',
            '0:02 three',
            '0:03 four',
            '0:04 five',
        ].join('\n'));

        expect(preview.children.some(child => child.text === '5 captions ready')).toBe(true);
        expect(preview.children.filter(child => child.cls.includes('paste-transcript-row'))).toHaveLength(3);
        expect(preview.children.some(child => child.text === '… and 2 more')).toBe(true);
    });

    it('uses the local video duration for the final line-format caption', () => {
        const { submitButton, type, onSubmit } = openModal({
            existingCount: 2,
            videoDurationMs: 10_000,
        });
        type('0:00 first\n0:05 second');
        expect(submitButton.text).toBe('Replace');
        submitButton.click();

        expect(onSubmit).toHaveBeenCalledWith([
            { startMs: 0, text: 'first' },
            { startMs: 5_000, durationMs: 5_000, text: 'second' },
        ]);
    });

    it('warns before replacing existing captions', () => {
        const { warning } = openModal({ existingCount: 3 });
        expect(warning?.text).toBe("This will replace all 3 captions in this video's transcript, including edits.");
        expect(warning?.children).toHaveLength(0);

        const single = openModal({ existingCount: 1 });
        expect(single.warning?.text).toBe("This will replace the current caption in this video's transcript, including edits.");

        const empty = openModal();
        expect(empty.warning).toBeNull();
    });

    it('cancels without importing', () => {
        const { cancelButton, type, onSubmit } = openModal();
        type('0:00 hello');
        cancelButton.click();
        expect(onSubmit).not.toHaveBeenCalled();
    });
});
