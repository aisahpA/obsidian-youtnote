import { App } from 'obsidian';
import type { TranscriptEntry } from '../types';
import { formatTimestamp } from '../utils';
import { parsePastedTranscript } from '../transcriptPaste';
import { BaseModal } from './MessageBoxes';

const PREVIEW_LIMIT = 3;

export class PasteTranscriptModal extends BaseModal {
    private readonly existingCount: number;
    private readonly videoDurationMs: number | undefined;
    private readonly onSubmit: (entries: TranscriptEntry[]) => void;
    private textarea!: HTMLTextAreaElement;
    private previewEl!: HTMLElement;
    private submitButton!: HTMLButtonElement;
    private parsedEntries: TranscriptEntry[] = [];

    constructor(
        app: App,
        existingCount: number,
        videoDurationMs: number | undefined,
        onSubmit: (entries: TranscriptEntry[]) => void,
    ) {
        super(
            app,
            'Paste transcript',
            'Paste timestamped captions from a file or copied transcript. Only lines that start with a timestamp are imported.',
        );
        this.existingCount = existingCount;
        this.videoDurationMs = videoDurationMs;
        this.onSubmit = onSubmit;
    }

    protected renderContent(contentEl: HTMLElement): void {
        if (this.existingCount > 0) {
            const text = this.existingCount === 1
                ? "This will replace the current caption in this video's transcript, including edits."
                : `This will replace all ${this.existingCount} captions in this video's transcript, including edits.`;
            contentEl.createDiv({
                cls: 'youtnote-plugin__paste-transcript-warning',
                text,
            });
        }

        this.textarea = contentEl.createEl('textarea', {
            cls: 'youtnote-plugin__paste-transcript-input',
            attr: {
                placeholder: 'Paste timestamped captions here (for example, 0:00 hello, [00:05] world, or srt/vtt cues)',
                'aria-label': 'Pasted transcript',
                spellcheck: 'false',
            },
        });
        this.textarea.addEventListener('input', () => {
            this.refreshPreview();
        });

        this.previewEl = contentEl.createDiv({
            cls: 'youtnote-plugin__paste-transcript-preview',
        });

        this.refreshPreview();
        this.textarea.focus();
    }

    private refreshPreview(): void {
        this.parsedEntries = parsePastedTranscript(
            this.textarea.value,
            this.videoDurationMs === undefined ? undefined : { videoDurationMs: this.videoDurationMs },
        );
        this.renderPreview();
        if (this.submitButton) {
            this.submitButton.disabled = this.parsedEntries.length === 0;
        }
    }

    private renderPreview(): void {
        this.previewEl.empty();

        if (this.parsedEntries.length === 0) {
            this.previewEl.setText(
                this.textarea.value.trim() === ''
                    ? 'Paste captions to see a preview.'
                    : 'No timestamped captions found. Start each line with a timestamp such as 0:00, 00:05, 1:02:03, [00:00], or paste SRT/VTT cues.',
            );
            return;
        }

        const count = this.parsedEntries.length;
        this.previewEl.createDiv({
            cls: 'youtnote-plugin__paste-transcript-count',
            text: `${count} ${count === 1 ? 'caption' : 'captions'} ready`,
        });

        for (const entry of this.parsedEntries.slice(0, PREVIEW_LIMIT)) {
            const row = this.previewEl.createDiv({
                cls: 'youtnote-plugin__paste-transcript-row',
            });
            row.createSpan({
                cls: 'youtnote-plugin__paste-transcript-time',
                text: formatTimestamp(entry.startMs / 1000),
            });
            row.createSpan({
                cls: 'youtnote-plugin__paste-transcript-text',
                text: entry.text,
            });
        }

        if (count > PREVIEW_LIMIT) {
            this.previewEl.createDiv({
                cls: 'youtnote-plugin__paste-transcript-more',
                text: `… and ${count - PREVIEW_LIMIT} more`,
            });
        }
    }

    protected renderButtons(buttonsEl: HTMLElement): void {
        this.createButton(
            buttonsEl,
            'Cancel',
            'youtnote-plugin__modal-button youtnote-plugin__modal-button--secondary',
        );

        this.submitButton = this.createButton(
            buttonsEl,
            this.existingCount > 0 ? 'Replace' : 'Import',
            'youtnote-plugin__modal-button youtnote-plugin__modal-button--primary',
            () => {
                if (this.parsedEntries.length === 0) return;
                this.onSubmit(this.parsedEntries);
            },
        );
        this.submitButton.disabled = this.parsedEntries.length === 0;
    }
}
