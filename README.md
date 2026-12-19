# Obsidian Youtnote Plugin

<div align="center">

![Youtnote Logo](docs/images/youtnote-logo.png)

### Youtnote

---

<p style="margin-top:50px;" align="center">
  <img src="docs/images/3icons.png" width="200" alt="AI, Obsidian, and YouTube" />
</p>


</div>

Take timestamped Markdown notes with live preview editing across multiple embedded YouTube videos, all inside a single Obsidian note. Download video transcripts and use **AI** to generate timestamped notes. Then, if you want, export everything back to clean Markdown. **Youtnote** keeps the video player and your research notes in lockstep so you never lose the context of what you were watching. Works on desktop and mobile.

> [!NOTE]
> **This is a fork of [khaldevmedia/obsidian-youtnote](https://github.com/khaldevmedia/obsidian-youtnote).** It carries work that hasn't been merged upstream yet and is distributed through GitHub Releases for BRAT users — see [Installation](#installation). The upstream project remains the stable, community-published version.

## Screenshots

> [!NOTE]
> These screenshots are from the upstream build and show the workflow only. This fork's notes pane, header row and timestamp styling differ in places — treat them as illustrative, not as a pixel-exact preview.

#### Add videos by URL and add timestamped notes to them.

![Add videos and notes](docs/images/demo-01.gif)


---

#### Resizable panes, sortable videos list, and more..

![UI overview](docs/images/demo-02.gif)

---

#### Fetch transcript and generate notes by AI.

![UI overview](docs/images/demo-03.gif)


## iOS and iPadOS playback

On iOS and iPadOS, WKWebView drops the HTTP `Referer` header, so the YouTube IFrame API fails with **Error 153**.

This fork works around it with a small **self-hosted player shell** (`docs/ios-player-shell.html`): YouTube is loaded inside that page, and the plugin talks to it over `postMessage`, which keeps play, pause, seek, and the current playback time working.

If the shell can't be reached within 5 seconds (offline, domain blocked, GitHub Pages unreachable), the plugin degrades to Obsidian's built-in embed. Playback still works, but the plugin has no API access: **pause and seeking are unavailable** (seeking falls back to reloading the iframe), and the playback head shows a cached position instead of tracking live playback.

The shell is pinned at `https://aisahpa.github.io/obsidian-youtnote/ios-player-shell.html`. The upstream build still has the raw Error 153 problem, so this section only describes the fork build. Technical background: [docs/error-153-ios.md](docs/error-153-ios.md).

## Features
- **Multi-video timeline**: Track any number of YouTube videos inside the same file, reorder them with drag & drop, and jump between them instantly.
- **Timestamped note cards**: Click a note to expand or fold it, click its timestamp to seek the YouTube iframe to that second (with optional autoplay), or edit timestamps inline with validation.
- **Native Obsidian Live Preview editor**: The note editor embeds Obsidian's own CM6 Live Preview, so hotkeys, themes, and plugins work exactly as you expect.
- **Sticky player on phones**: Keep the video visible while scrolling through long note stacks thanks to the "pin on phone" option.
- **Duplicate timestamp merging**: Clean up messy sessions by merging duplicate timestamps into a single consolidated note.
- **One-click exports**: Export the active video or every video in the file to Markdown, optionally opening the generated file automatically.
- **Metadata fetch**: Paste any YouTube URL (Standard, Live, Shorts).
- **Note stats**: Optional per-video word & character counts.
- **General notes**: Add one timestamp-less note per video for summaries, overviews, or context that doesn't belong to a specific moment. General notes sit at the top of the note list and are visually distinct.
- **Search notes**: Filter notes for the active video by text content or timestamp. The search bar lives in the notes pane header and clears automatically when switching videos or adding new notes.
- **URI scheme**: Let external tools (scripts, browser bookmarks, automation) add videos and notes to youtnotes in your vault via `obsidian://youtnote` URIs. Disabled by default. See the [URI Scheme Guide](docs/uri-scheme-guide.md).
- **Video transcripts**: Fetch a video's YouTube captions into the youtnote (pick the caption track when several exist), or paste timestamped captions from a file or copied transcript to import or replace them; browse captions alongside the player, click a timestamp to seek, copy captions, edit caption text, and create notes directly from any caption. Each caption is stored on a plain, greppable line containing an HTML-comment timestamp and duration marker (`<!-- t=M:SS.mmm d=N -->`) followed by the caption text.
- **AI-generated notes**: Optionally generate timestamped notes from a video's transcript using OpenAI, Anthropic, Google (Gemini), or a custom OpenAI-compatible endpoint. Configured API keys are stored in Obsidian Keychain (SecretStorage), not plugin data so they won't sync with your vault for security.
- **Cards or list layout**: Shrink the note list to a compact list when a video has many notes, or keep the full cards (the default on a fresh install). The choice is remembered per device.
- **Copy notes as Markdown**: Right-click a note to edit it, edit its timestamp, copy it as Markdown (with a link back to the video or the exact timestamp), or delete it.
- **Mobile fullscreen**: Hide the note's title bar and navigation so long note stacks get the whole screen.
- **Playing vs. selected**: The playback head marks what is actually playing and follows the video, while the selected video stays selected until you pick another.


## Installation

### This fork (BRAT)

1. Install and enable the [BRAT](https://community.obsidian.md/plugins/obsidian42-brat) plugin.
2. Run `BRAT: Add a beta plugin for testing` and enter `aisahpA/obsidian-youtnote`.
3. BRAT installs the highest release, pre-releases included — that is the preview build described here.

BRAT only writes `main.js`, `manifest.json`, and `styles.css`, so your existing settings are kept. **Don't uninstall the official version first** — this build uses the same plugin id (`youtnote`), so the files are simply replaced.

> [!WARNING]
> Don't use Obsidian's "Update all" while this build is installed. The community updater looks the plugin up by id and would replace it with the upstream version.

### Upstream community version

- `Settings → Community Plugins → Browse`, search for "Youtnote", then install and enable it — or install from the [community plugin page](https://community.obsidian.md/plugins/youtnote).

### Manual install

1. Download `main.js`, `manifest.json`, and `styles.css` from the [fork's Releases page](https://github.com/aisahpA/obsidian-youtnote/releases).
2. Copy all three into `<vault>/.obsidian/plugins/youtnote/`, replacing the existing files.
3. Reload Obsidian (`Ctrl/Cmd + R`).

To go back to the upstream build, remove the plugin folder and install it again from the community list. Your Youtnote settings live in that folder and will be **lost**; your notes are untouched.

## Usage
1. **Create a Youtnote file** via the ribbon icon or the `New youtnote` command. A file with `youtnote: true` frontmatter opens in the custom view.
2. **Add videos** with the YouTube URL field. Duplicates are prevented automatically.
3. **Select a video** to switch the notes shown. By default the video loads as soon as a file opens, keeping the same iframe instance while you switch videos. Turn off **Load video when opening a file** in settings to keep opening note-only: the player then starts from the play button in the player box or the first timestamp/caption click.
4. **Add notes** using the `+` (or keyboard shortcut): once the player is running, Youtnote auto-grabs the current playback time. Before the player has been started, the new note opens at its timestamp field so notes never depend on video loading.
5. **Edit in Live Preview** by double-clicking a note. Use the configured newline shortcut (`Enter` or `Shift+Enter`) to save.
   - Click a note to show the whole note; click again to fold it back to two lines.
   - The expand toggle in the notes header opens every visible note at once, and closes them all on the next click (it follows the search filter, so it only acts on what you can see).
6. **Jump around** by clicking any timestamp: the player seeks (and optionally autoplays) to that moment.
7. **Add a general note** using the note icon in the notes header, perfect for video summaries or context without a timestamp. One per video.
8. **Search notes** using the search bar in the notes header to filter by text or timestamp (e.g. `1:23`). Only filters the active video's notes.
9. **Fetch the transcript** with the captions icon in the notes header. In the transcript view, click a timestamp to seek, hover a caption to copy it, edit its text, or turn it into a note. Use the search bar to filter captions and the re-fetch icon to reload them from YouTube. With the transcript view open, use the paste icon in the transcript header to import or replace captions with pasted timestamped text (for example `0:00 Hello`, `[00:05] World`, or SRT/VTT cues). The caption at the current playback position is highlighted, and optional auto-scroll keeps it centered as the video plays — if you scroll away manually, use the sync button to jump back to the current caption.
10. **Generate notes with AI** using the bot button in the notes or transcript header (requires AI to be enabled in settings). All dialog fields are optional: add custom instructions, limit the maximum number of notes, and choose whether to add to or replace existing notes. While generating, a status row with a Cancel button lets you abort the request.
11. **Export** single-video or full-note markdown via the header buttons.
12. **Switch layouts** with the layout button in the notes header: cards for reading, list for scanning many notes. Each device remembers its own choice.
13. **Right-click any note** for **Edit**, **Edit timestamp**, **Copy as Markdown**, or **Delete**.
14. **Go fullscreen on mobile** with the fullscreen button to reclaim the title bar and navigation space.

## Storage format

Youtnote stores videos, notes, and transcripts in plain Markdown files using versioned HTML-comment markers (current format: **v2**). See the [storage format reference](docs/storage-format.md) for the complete layout, examples, and compatibility/conversion details.

## Settings Overview
All options live under `Settings → Youtnote`; the autoplay toggles below sit in the **Behavior** section:
- **Pin video on phone**: Keep the iframe sticky while scrolling on mobile.
- **Autoplay when jumping to a timestamp**: Start playing when you click a note or transcript timestamp while the video is paused. Off by default; a file saved with either older autoplay flag on keeps it on.
- **Autoplay on video select**: Choose whether switching videos in the list starts playback. Adding a video never starts playback.
- **Remember playback position**: Keep each video's playback position when switching videos in the same file.
- **New line trigger**: Decide whether `Enter` or `Shift+Enter` inserts a newline vs. saves.
- **Open exported file**: Automatically open the generated Markdown file in a new tab.
- **Show note statistics**: Display total word/character counts in the note list header.
- **Auto-scroll transcript during playback**: Keep the active caption centered as playback advances; the sync button remains available when disabled.
- **Switch to notes after creating a note from transcript**: Return to the note list and select the newly created note.
- **Enable AI-generated notes**: Turn on AI features and pick a provider (OpenAI, Anthropic, Google Gemini, or a custom OpenAI-compatible endpoint), then choose its Keychain secret, model, and request timeout. Disabled by default.
- **Enable uri scheme**: Let external tools add videos and notes via `obsidian://youtnote` URIs. Disabled by default. See the [URI Scheme Guide](docs/uri-scheme-guide.md).

Note layout and mobile fullscreen are view controls in the notes header, not settings; each device remembers its own choice.

## Exporting Notes
- **Single video export**: each video gets its own Markdown file (with timestamps preserved) using the `Export` button beside the note counter.
- **Full file export**: consolidates every video + note into one Markdown file using the header action or view action.
- General notes are exported with a `**General note:**` heading, placed at the top of their video's section.
- Exported Markdown uses real, clickable YouTube timestamp links such as `[1:23](https://youtu.be/VIDEO_ID?t=83)` — the structural comment markers above only exist inside youtnote files.

## AI-generated notes

Youtnote can generate timestamped notes from a video's transcript with an AI provider. Enable it under `Settings → Plugin Options → Youtnote → AI`:

- **Provider**: OpenAI, Anthropic, Google (Gemini), or **Custom** for any OpenAI-compatible endpoint (for example a local server such as Ollama or LM Studio).
- **API key secret**: Configured keys are stored in Obsidian Keychain via SecretStorage, not in `data.json`. Required for hosted providers; optional for Custom, where local servers often need no key.
- **Base URL** (Custom only): the OpenAI-compatible `/v1` base URL, e.g. `http://localhost:11434/v1`. Self-signed TLS certificates are not supported. Plain `http://` connections are unencrypted and may not work on iOS — a warning is shown in settings.
- **Model**: choose a text-generation model supported by the selected provider, or type a chat model ID directly for Custom. Refresh models / Test connection loads the model list without replacing an existing selection; a warning appears if the selected model is absent from the refreshed list.
- **Request timeout**: seconds before a request times out; the custom timeout defaults higher because local models can be slower.

Youtnote checks that a provider, model, and required API key are configured before starting generation or asking to fetch a missing transcript. Custom providers also require a valid base URL, but their API key remains optional.

Generation uses the selected video's transcript text and waits for a complete, non-streamed response. Youtnote requests structured JSON and validates timestamps, note bodies, maximum note counts, and any requested general note before saving. Invalid output gets one correction request; if it still fails validation, Youtnote attempts Markdown compatibility mode. If the provider explicitly rejects structured output, Youtnote goes directly to compatibility mode. A notice identifies compatibility-mode results so you can review their formatting.

Incomplete, refused, or blocked responses are not saved or automatically retried. If generation reaches an output limit, try a smaller **Maximum notes** value or ask for shorter notes through **Custom instructions**. Authentication, billing, rate-limit, and endpoint errors are reported rather than treated as formatting failures.

Successful results follow your chosen append/replace options for timestamped notes and the general note. While generation is in progress, a **Cancel** button lets you discard the result even if the response arrives later. Failed or cancelled generation does not replace existing notes.

## AI Agent Skill

Youtnote ships with a ready-to-use **agent skill** that lets an AI coding assistant (Claude Code, Cursor, OpenCode, Codex, Devin, Copilot, etc.) convert a timestamped YouTube transcript into a valid Youtnote file for you. Hand the agent a fetched transcript and the video URL, and it writes a `.youtnote.md` file with correct frontmatter, timestamped notes, and an optional general-note summary, ready to open in Obsidian.

The skill does **not** fetch transcripts itself; pair it with any transcript-fetching tool or skill you already use.

**Install:** copy the entire [`create-youtnote`](docs/skills/create-youtnote) folder (the one containing [`SKILL.md`](docs/skills/create-youtnote/SKILL.md)) into your agent's skills directory, e.g. `.claude/skills/`, `.cursor/skills/`, `.opencode/skills/`, `.devin/skills/`, or `.agents/skills/`. The result should look like `<skills-dir>/create-youtnote/SKILL.md`.

## Support My Work
Youtnote is a passion project maintained in spare hours. If it helps your research or learning workflow, consider sponsoring future development:
- ❤️ [Ko-fi](https://ko-fi.com/khaldevmedia)
- 💼 [GitHub Sponsors](https://github.com/sponsors/khaldevmedia)

Every donation goes toward maintenance time, new features, and better documentation. Thank you!

These links point to the upstream author ([khaldevmedia](https://github.com/khaldevmedia)). This build is a fork; donations don't reach the fork maintainer.


---
Happy annotating! Open an issue or start a discussion if you have feature requests, questions, or feedback.
