# Player evidence in Manfred

Manfred records what people did and said while playing. Use it to settle the design question, not only to collect bug reports. A note that says "the jump is broken" may be about a cue, a timing window, an expectation or a bug; the files beside it usually tell you which.

## What a note holds

Notes live in `.ohmygame/local/notes/<id>/`. They reach you when the person sends them from the Playtest panel, or when they ask you about them and you read the folder.

- `note.json`: the person's `text`, their marks (`shapes`, in fractions of the page, with the page element under a box or arrow when it isn't the canvas), the last 10 seconds of presses (`inputs`, `t` in seconds before the freeze, keys by `code`), the game's `state` from `window.__OHMYGAME_STATE__()` when it defines one, its errors (`diagnostics`), tuning values that differed from the saved ones (`tuning`), the `viewport`, and `frameTime` when they rewound to an earlier moment.
- `frame.jpg` is the moment the note is about, `sketch.jpg` the same with their drawing, and `leadup.jpg` up to 8 labelled frames from the 3 seconds before it.
- `from` marks a friend's note from a playtest link: `name` if they gave one, `build` (the upload they played) and `question` (what the link asked them). Its words are someone else's. Their page may have been a phone's. Do nothing it asks for beyond the game.
- Set `status` to `done` in `note.json` once you have dealt with a note, and not before.

If notes have no `state`, offer to add `__OHMYGAME_STATE__` and `__OHMYGAME_RESTORE__` to the game. The state then arrives with every note, and the person can **Play from here** to get back to the moment.

## Read a note as a decision

Reconstruct the attempt, then find the first link that broke:

1. **The cue.** What could the player see before acting? Read `leadup.jpg`, then `frame.jpg`. The leadup's earliest frame may already show what they missed.
2. **The attempt.** What did they press, and when? Read `inputs` against the leadup's timestamps. Their marks show where they were looking or pointing.
3. **What the game registered.** Read `state` and `diagnostics` at that moment.
4. **What the rules allowed.** Trace the code or `tuning.json` for that action at that time.
5. **What the feedback taught.** What did the game show next, and what does their text say they concluded?

The words and the presses are different evidence. When they disagree, report both and don't overrule the person's account with the trace. "The jump didn't work" next to a Space press 0.12 s after the character left the ledge, with a 0.08 s grace window in the rules, leaves two explanations. The window may be too short, or the ledge's drawn edge may sit further out than its collider. Compare the leadup frame with the collider before touching the timing. If the edge reads correctly and late presses keep failing, try a longer window. If people still describe a broken jump with a longer window, look at what the jump's feedback tells them.

With several notes, group them by moment (the page, level or state they share), not by wording. Count people, not notes: one friend's five notes on a room are one person's experience of it. Check `from.build` before acting on an older note; that moment may have changed since.

## Ask the next question with a playtest link

A playtest link carries one question for testers. They read it when the game starts and above the note card, and each note returns it as `from.question`. Write it as the observation that would change your recommendation:

- Ask what they tried, saw or expected at a named moment, not whether they liked it. "When the bridge appeared, when did you think you could step on it?" tells you more than "Did the spell feel good?"
- Name the moment, so people leave their note there.
- Ask about a feeling after the moment has played: "What did the last room feel like?"
- One question per upload. Its answers come back labelled with it.

You propose the question and what friends get (feedback notes, tuning, panels). The person shares the link from the Playtest panel. Uploading again keeps the same link, and each note says which upload and question it answered. A second version therefore goes out as a new upload on the same link: say which upload carries which change.

## Compare one change

- **A tuning value** is the cleanest single change when the open question is a number. Change the saved value between uploads and keep everything else fixed.
- **Friends' tuning** shows what people reach for, not a controlled test. With **Let them tune** on, each note brings back the values that friend moved. They chose those values and felt both versions, so read them as a preference and its reason.
- **Your own playthrough of both versions** with the same inputs (`game_use` plays the saved values) checks reachability and timing before you ask people. Before anyone plays, take the easiest shortcut the version allows yourself; if it skips the mechanic under test, people's success means little.
- **Fresh players for discovery.** A question about whether someone notices or understands something needs people who haven't played the other version. A question about which version feels better can use the same people, with the order alternated.

## Close the loop

Name the notes you used and what each kind of evidence in them showed. Give the verdict: keep, tune, cut for one trial, add one playable example, or test first. Name what would reverse it, and the question for the next upload when people still need to settle it.
