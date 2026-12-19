# IPA Lookup (`ipa-lookup@klair`)

A GNOME Shell extension (45–50) for looking up English IPA, multi-source definitions, and word pronunciation directly from the top bar.

## Features

- **Multi-source lookup:** Queries [Free Dictionary API](https://dictionaryapi.dev/), [Datamuse API](https://www.datamuse.com/api/), and [Urban Dictionary API](https://www.urbandictionary.com/) in parallel for broader coverage (single words, compound words, phrasal verbs, and slang).
- **Hyphenated / compound word fallback:** Automatically splits words like `multi-material` into parts when no exact match exists.
- **Pronunciation on demand:** Click **Pronounce** to hear the word using Google Translate TTS (online) with automatic offline fallback to `spd-say`.
- **Settings menu:** Toggle between Google Translate Audio and Offline Audio (`spd-say`), and adjust speech speed (`0.5x` – `1.5x`).

## Requirements

- GNOME Shell `45`–`50`
- For online audio with speed control: `ffplay` (or `mpv`, or `gst-play-1.0`)
- For offline audio fallback: `spd-say` (Speech Dispatcher)

## Installation

Copy or clone this directory into `~/.local/share/gnome-shell/extensions/ipa-lookup@klair`, restart your GNOME Shell session (or log out and back in on Wayland), then enable it:

```bash
gnome-extensions enable ipa-lookup@klair
```
