---
name: using-manfred
description: "Answer where something is in Manfred or how to do it by hand: playtest notes, sharing a playtest link, tuning, recording, Quick Ask, panels, Play, device sizes, publishing and agent instructions. Use for \"where is…\", \"can I…\" or \"how do I…\" questions about the editor itself."
---

# Using Manfred

For a "where is it" or "can I" question, give the shortest path and the first action. Leave the project and the person's view as they are unless they ask you to change something. You can't press the editor's buttons: say where they are, and never claim to have clicked one. The person can always do these things by hand; offer to do the part your tools can do, such as adding tuning or a state hook to the game.

Names below are the English labels. In another language, describe the place (the Game panel's toolbar, its **More** menu) as well as the label. When a control isn't where this says, say what you could verify and ask what they see.

## While playing

| The person wants to… | Where |
|---|---|
| Leave a note at a moment | **F1** in the game freezes it. They write and draw (1 pen, 2 arrow, 3 box), can rewind the last 4 seconds, and Enter saves it while the game goes on. |
| Put a drawing in the message they're writing | **Sketch on the game** in the Game panel's toolbar; Enter attaches it. |
| Send notes to the agent | The **Playtest** button in the Game panel's toolbar lists them: **Send to chat**, **Send all … to the chat**, **Mark done**. |
| Go back to a note's moment | **Play from here** on the note, once the game reports its state. Otherwise the panel offers **Ask the agent to make it replayable**. |
| Ask a quick question without leaving the game | **F2**, or **Quick Ask (F2)** in the toolbar. **Save as note** keeps the answer. |
| Change values while it runs | **More** (…) → **Tune the game**. Nothing is kept until they save in that panel. The game needs a `tuning.json`; the agent can add one. |
| Record a video | **More** → **Record the game**, or ⌘⇧R (Ctrl+Shift+R) while playing. It is saved to the Library. |
| Use a tool built for this game | **Panels** in the toolbar opens the drawer. Its empty state offers starters, such as **Build a config board**. |
| Play in a window of its own | **Play** in the project's top bar. **Return to game** brings it back to the front. |
| Reload or start over | F5 in the game reloads and keeps their place when the game reports its state; Shift+F5 starts fresh. **More** → **Reload preview** also starts over. |
| Try a phone or tablet size | **More** → the device sizes (**Tablet**, **Mobile**, **Mobile landscape**). |
| Watch the agent play | **AI playtest** in the toolbar, shown while the agent is playing. |
| Fix an error the preview shows | **Ask Agent to fix** on the error puts it in the composer; **View logs** shows the service output. |

## Sharing and publishing

| The person wants to… | Where |
|---|---|
| Let friends play and leave notes | **Playtest** → **Share playtest**. The first time it asks for their playtest host's address and key. |
| Choose what friends get | **Friends get: …** under the link: **Feedback notes**, **Let them tune**, panels one by one, and a **Question for testers**. |
| Send the latest version to the same link | **Update the shared game**. Friends' notes say which upload they played. |
| Collect friends' notes | They arrive by themselves while the Playtest panel is open, or with **Check for notes**. They show under **Friends**. |
| Stop sharing | **End link**. The game and any notes still on the host leave it. |
| Get a web build to host elsewhere | **Publish** in the top bar → **Export web build**. |
| Publish to the community | **Publish** → **Publish to the Manfred community**. |
| Take the whole project elsewhere | **Export project** in the project's menu on the Projects page. |

## The agent and the project

| The person wants to… | Where |
|---|---|
| Give the agent instructions for every project | **Settings** → **Subscription Agents** → **Agent instructions**. |
| See what the agent was told in this conversation | The conversation menu → **This conversation's instructions**. |
| Send a message later | `/later 30m <message>` in the composer (also `2h`, `1d`, or a time such as `02:30`). |
| Turn the web preview on or off | **Project settings** → **Web preview**. |
| Add a plugin's tools or Skills | **Plugins** in the main sidebar. |
