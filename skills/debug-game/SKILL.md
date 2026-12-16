---
name: debug-game
description: "Find the cause of a game bug before changing code, from the person's playtest note, the preview's errors or your own playthrough, then prove the fix on the same moment. Use for errors, crashes, a broken scene, missing assets, or gameplay that does something it shouldn't."
license: MIT
---

# Debug a game

Find the cause before changing anything. A patch on a symptom costs a turn now and another later. This method is adapted from Summer Engine's `debug-game` and `playtest-and-verify` skills (MIT); see [LICENSE.md](LICENSE.md).

## Start from the failure as it happened

Collect the failure's own evidence before forming a theory. Each source answers a different question; say which one a conclusion rests on.

| Source | What it tells you |
|---|---|
| **The person's note** (`.ohmygame/local/notes/<id>/`) | What they saw (`frame.jpg`, and `leadup.jpg` for the 3 seconds before), what they pressed (`inputs`), what the game said about itself (`state`), its errors then (`diagnostics`),, which tuning values were moved (`tuning`), and the page size (`viewport`). |
| **The preview's errors** | Compile failures, failed module loads, uncaught exceptions and rejected promises, with file and line. `game_use` returns the console and failed requests of its own page; the person's page and the Play window keep their own. |
| **Your own playthrough** (`game_use`) | Whether the failure reproduces with real input, what the page shows, and the bridge's `snapshot` when the game has one. |
| **The code and assets** | The exact lines an error names, the files a scene loads, and the paths it loads them by. |

[Reading a note as a decision](../game-design/references/player-evidence.md) walks through the frames, presses and state in order. Read the note's words as the person's account and the presses as their attempt; when they disagree, keep both.

## Get back to the moment

A failure you can trigger on demand tells you why it happens and, later, whether the fix worked. Take the cheapest route that gets there reliably:

1. **Real input from the start.** Open the game with `game_use` and play the presses the note recorded, at their timing.
2. **The game's own bridge.** With `__OHMYGAME_PLAYTEST__`, use `reset`, `setSeed` and `step` to reach a timed or random state, and `snapshot` to read it. Still finish with real input and a capture: the bridge proves the state, not what a player sees.
3. **The person's moment.** A game that defines `__OHMYGAME_STATE__` and `__OHMYGAME_RESTORE__` lets the person press **Play from here** on the note. Ask them to, and to tell you what happens, when your tools can't reach that state.
4. **A smallest test-only bridge.** When nothing above reaches the state, add the narrowest bridge method that does. Normal play must not depend on it.

Match the conditions the failure happened under. A friend's note may come from a phone: set the viewport to its size and use touch. A note with moved tuning values happened under those values. A multiplayer fault needs every player acting at once (`actTogether`), not one session after another.

## Find the cause

Trace backward from the symptom to its source and form one hypothesis. If the evidence contradicts it, inspect again rather than stacking a second guess on the first. Causes that recur in games built here:

- **A path that works in the preview and not when published:** asset URLs starting with `/` instead of relative ones, or a file name whose letter case differs from the file's.
- **Input that does nothing:** a menu or dialog still gating input, focus or pointer lock lost, a key bound under another `code` (`KeyZ` against an AZERTY layout), or touch never wired.
- **Behaviour that depends on frame rate:** movement or timers that count frames instead of elapsed time. These differ on a phone or a busy laptop, and when a note freezes the game.
- **State that is right in one place and wrong in another:** two copies of the same value, or a UI that keeps its own state instead of reading the owner's.
- **Something that happens once:** setup that runs on every scene entry, listeners added twice, or a restart that doesn't clear what the last run left.
- **Rendering:** a WebGL context lost, a camera's near or far plane cutting the object, a material or texture that failed to load, or an object drawn behind an opaque layer.

## Fix the cause and prove it

Make the smallest change that removes the cause. Then prove it on the same moment:

- **Run the same repro after your last edit.** A capture or check from before a later tweak doesn't count, however small the tweak.
- **Check one neighbour you didn't touch.** After a collision fix, walk a nearby wall that worked before. After a map edit, look at the changed cells and an untouched one beside them.
- **Write a test only for behaviour the player relies on.** Make it one that would still pass if the code were rewritten to do the same thing. Searching a file for a name proves nothing about the game.
- **Keep the kinds of proof apart.** A build that compiles, a bridge snapshot, real input with a capture, and the person confirming on their own device each prove something different.

Report the cause, the fix, what you ran to prove it, and what you couldn't check, such as sound, a device you don't have, or how it feels. When the bug came from a note, ask the person to try their moment again with **Play from here** where the game supports it. Set the note's `status` to `done` only once the fix is proven.
