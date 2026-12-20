# CadenceLock (Lite) — Keystroke Rhythm Authenticator

Vanilla HTML + CSS + JavaScript. No frameworks, no biometric/math libraries, no build step.
Open `index.html` (or deploy the folder as a static site).

**Live site:** https://aadikrishna369.github.io/cadencelock-lite/

**Screenshot/Recordings:

**<img width="1917" height="866" alt="image" src="https://github.com/user-attachments/assets/ebea247a-2af7-4034-98fd-6ef3a43e951e" />

https://github.com/user-attachments/assets/3163aa85-937e-4e7b-a542-bf9529564d06

## How it works
1. **Enroll:** type a passphrase (e.g. `script wars 2026`) 3 times. The first rep sets the phrase; reps 2 and 3 must match it exactly. The per-gap average of the 3 reps is saved to `localStorage` as the rhythm profile.
2. **Unlock:** type the passphrase again. The typed gaps are compared with the profile, a similarity percentage updates live, and **Enter** gives the verdict (granted at **>= 70%**).
3. **Cadence bars:** for every character, a blue bar shows the expected gap and a colored bar shows your actual gap (green close, amber drifting, red off), with the ms numbers underneath.

Other features: tolerance slider, Normalized Rhythm mode, last-5 attempt history, responsive layout, keyboard accessible (native form controls, visible focus, `aria-live` verdicts, color is never the only signal).

> Note: the passphrase text is stored in `localStorage` in plain text because this is a client-only demo. A real system would store a salted hash.

## Input hygiene
- Timing uses `performance.now()` only (never `Date.now()`).
- `keydown` with `event.repeat` is cancelled with `preventDefault()`, so a held key adds neither a character nor a timestamp.
- `paste` and `drop` (and `beforeinput` of those types) are blocked in both enroll and unlock fields.
- Backspace, selection-delete and Ctrl+Backspace pop timestamps. Editing in the middle of the text or inserting several characters at once resets the attempt. `Esc` clears it.

## README Questions

### Question 01 — I type 5 letters, hit Backspace twice, then hold Shift for a capital letter. How does your keydown handler keep the timestamps synced with the actual text?

The core invariant in `capture()` (`app.js`) is **`times.length === input.value.length`**.

- `keydown` only *stamps* a candidate time: if `e.key.length === 1` (a real character, no Ctrl/Meta/Alt) it sets `pending = performance.now()`. The `input` event decides what actually changed:
  - one new character appended -> `times.push(pending)`;
  - text got shorter -> `times.length = v.length`, which drops exactly the entries whose characters disappeared;
  - anything else (mid-text edit, multi-char insert) -> `reset()`.
- **5 letters:** 5 timestamps. **Backspace x2:** each `input` event sees a shorter value that is a prefix of the old one, so `times.length` goes 5 -> 4 -> 3 (nothing is stored for the Backspace key itself). The next letter pushes the 4th timestamp, so the gap is measured from the 3rd surviving character's keydown.
- **Shift:** pressing Shift fires a `keydown` whose `e.key` is `"Shift"` (length > 1), which is ignored. Only the keydown of the letter (e.g. `"H"`, length 1) sets `pending`, and its single `input` event pushes a single timestamp. So a capital costs one entry, not two.
- **Held keys:** `e.repeat` keydowns are `preventDefault()`ed, so no extra character and no extra timestamp appear.

Gaps are never stored; `getIntervals(times)` recomputes them from the timestamps on every render, so there are no off-by-one leftovers after deletions.

### Question 02 — If the saved gap between two keys is 200 ms and I type it in 300 ms, what exact score does your code give me, and what changes when I drag the tolerance slider?

`score(expected, actual, tol, normalize)` computes, for each gap, `max(0, 1 - |actual - expected| / tol)`, and the similarity is the **mean of those gap scores x 100**.

For one gap of 200 ms expected vs 300 ms typed (error = 100 ms), in strict mode:

| Tolerance | Gap score |
|---|---|
| 100 ms | 1 - 100/100 = **0%** |
| 150 ms | 1 - 100/150 = **33%** |
| **250 ms (default)** | 1 - 100/250 = **60%** |
| 400 ms | 1 - 100/400 = **75%** |

So the slider sets how many milliseconds of error cost you the entire gap: dragging it right makes the same typing score higher (more forgiving) and dragging it left makes it stricter. The pass mark stays fixed at 70%, and the bars, meter and verdict all use the same slider value (changing it re-scores live).

In **Normalized Rhythm** mode the typed gaps are first multiplied by `sum(expected) / sum(actual)`, so typing the whole phrase uniformly 1.5x slower is forgiven and only the relative rhythm is compared. (For a single isolated gap that scaling makes it match exactly, so it would score 100%.)

## Files
| File | Role |
|---|---|
| `index.html` | Semantic layout: `<main>`, `<section>`, `<form>`, `<output>` |
| `style.css` | Dark theme, responsive grid, CSS custom properties for the match / mismatch states |
| `app.js` | `capture()`, `getIntervals()`, `score()`, enrollment, verification, chart and history |
