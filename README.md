# Human Typing Emulator (Chrome Extension)

Types a block of text — including Mexican Spanish — into whatever input,
textarea, or contenteditable field you last focused on the page, with
realistic keyboard-adjacent typos that get noticed and self-corrected as
you go, at human-like typing speeds.

## How it works

For each word:
1. A per-word chance (derived from your accuracy/tolerance setting) decides
   whether this word gets mistyped on its first attempt — one character
   swapped for a physically-adjacent QWERTY key (e.g. `h` → `g`/`y`/`u`/
   `j`/`b`/`n`), case preserved.
2. The word is typed out, one keystroke at a time.
3. If it came out wrong, it's corrected using your chosen deletion style,
   then typing continues to the next word.

Because every wrong word gets corrected before moving on, **the final text
always matches your source exactly** — "accuracy" here means how often a
word is mistyped on the *first* attempt (i.e. how often you see a
correction happen), not the accuracy of the finished text. The popup
reports this first-attempt accuracy after each run.

## Mexican Spanish support

- **US keyboard mode** (default): before typing, `á é í ó ú ü ñ` are
  converted to their plain equivalents (`a e i o u u n`) and `¿ ¡` are
  dropped — matching how most people actually type Spanish on a US
  keyboard, since those characters/dead-keys aren't available.
- **Spanish (Latin America) mode**: accented letters and `ñ` are typed as-is
  natively, and the typo generator can realistically drop an accent
  (e.g. typing `esta` instead of `está`) as one of its possible mistakes.

## Mistake correction styles

- **Ctrl+Backspace** — deletes the *entire* mistyped word in one action
  (like the real shortcut) and retypes it from scratch. Since a fresh
  attempt can mistype again, this can loop a couple of times before landing
  on the correct word (capped at 3 attempts to guarantee it finishes).
- **Backspace only** — presses Backspace one key at a time, stopping
  exactly at the character that was wrong, then types only the remaining
  correct tail. This is a single-pass fix and generally looks more natural,
  since most people don't nuke the whole word for one mistyped letter.
- **Mixed** (default) — every time a correction is needed, randomly picks
  one of the two styles above, weighted by the "Ctrl+Backspace used (%)"
  slider (default 50/50). The popup reports how many corrections used each
  style after each run.

## Timing

- **Keystroke delay**: the pause between every individual keystroke.
  Default **70–120 ms**.
- **Word-gap delay**: the (longer) pause specifically at the space/newline
  between words. Default **120–200 ms**.
- **Periodic (long) pause**: once 25–40 words have been typed (re-randomized
  each time), a long **5–30 s** pause is taken at the next natural boundary —
  the next line break or punctuation symbol (`, . ; : ! ?` and `…`). If the
  count is already past the target, it simply waits for that boundary. At a
  line break the line break is typed first, then the long pause is taken
  (it replaces the shorter line-break wait). Stop
  interrupts it instantly.
- **Line-break wait**: after every line break, an extra wait of **0.5–3 s**
  that scales with the length of the last sentence typed before the break
  (very short ≈ 0.5 s, 25+ words ≈ 3 s, small random jitter).
- **Punctuation pause**: right after typing a comma or period, an extra
  **0.5–1.2 s** pause, mimicking the brief beat most people take there.
- **Startup delay**: a fixed 400 ms pause after clicking Start, before the
  first keystroke — gives the popup time to fully close so typing never
  visibly starts while it's still on screen.

Every pause above is adjustable in the side panel's **Breaks (pauses)**
section (the numbers shown here are the defaults). Set a pause's min and max
to 0 to turn it off.

## Persistence

Your pasted text and all settings (keyboard layout, accuracy, deletion
style, mix ratio, timing) are saved automatically as you change them and
restored the next time you open the popup — even after closing it or
reopening the browser.

## Install (unpacked)

1. Unzip this folder somewhere permanent.
2. Open `chrome://extensions` in Chrome.
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and select the unzipped folder.
5. Pin the extension for easy access (puzzle-piece icon → pin).

## Use

1. Click into the text field on the page where you want the text typed
   (a normal `<input>`, `<textarea>`, or any `contenteditable` element).
2. Click the extension icon.
3. Paste your text, pick keyboard layout, deletion style, accuracy, and
   timing.
4. Click **Start Typing**. Typing continues on the page; the side panel stays
   open. Press **Pause** at any time, edit any settings (accuracy, delays,
   breaks, deletion style…), then press **Resume** — the new values apply from
   the next word on. While paused, a small **Cancel** button ends the run.
   (The text and keyboard layout are fixed for a run.) The on-page button
   works the same way: Type → Pause → Resume (✕ cancels).

## Notes & limitations

- Chrome blocks extensions from running on `chrome://` pages and the Chrome
  Web Store — this is a browser restriction, not a bug.
- The adjacency map covers letters, digits, and the Spanish accented
  letters/ñ; other punctuation is typed as-is (no neighbor swap).
- Works with most standard inputs, including React/Vue-controlled fields
  (it dispatches native `input`/`keydown`/`keyup` events and uses the
  underlying native value setter so frameworks pick up the change).
- Newlines: typed as a literal line break in `<textarea>` / contenteditable
  fields; ignored in single-line `<input>` fields (matches normal browser
  behavior).