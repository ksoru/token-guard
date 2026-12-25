<p align="center"><img src=".claude-plugin/icon.png" width="128" alt="token-guard: a shield with a gauge"></p>
<h1 align="center">token-guard</h1>
<p align="center">See how full your Claude Code session is, and never lose work to a full context.</p>

The longer a session gets, the more every request costs and the easier details get lost. token-guard keeps a small counter under your prompt, warns you in steps, and at 350K tokens has the session **stop, save everything to a handoff file, `/clear`, and go on from that file by itself**. If you prefer to decide each time, one command changes that.

![The four levels: green below 200K, yellow at 200K, orange at 300K, red at 350K](assets/levels.png)

## What happens at 350K

![Example: the session is told to stop, writes my-app-handoff.md, is cleared and goes on from that file](assets/cap.png)

1. **The session is told to stop** after the tool call that is running. An idle session is woken up for it.
2. **Running agents are told too**, after their next tool call: save your work, end with a short report.
3. **Everything goes into your handoff file**: what is done, what is half done and where, what each agent finished, open questions, the exact next step.
   - **You already use one?** The session updates the handoff it is working with, in its own structure. With several in the project it takes the one of the current work and leaves the others alone.
   - **You have none?** It creates a short `<project>-handoff.md` with the latest work: what you asked for, what was done last, changed files, what is unfinished, the next step.
   - **It stays small.** Every new session reads the whole file, so the session is told to keep it under 20 KB: finished work and history move word for word into an archive file that is only searched. Open work, your orders and limits stay.
4. **The conversation is cleared and goes on**: token-guard runs `/clear` and starts the fresh conversation with the handoff file. Before that it counts down **15 seconds** above the prompt: click **Stop**, or press `1` with an empty prompt, and nothing is cleared. You can then quit and start a new session yourself; the path of the handoff stays in the transcript. Sending a message during the countdown stops it too. Nothing is cleared when the file was not really updated, when the session says it could not save everything, or when you interrupt the saving.

## Go on by itself, or ask

| Command | At 350K |
|---|---|
| `/token-guard continue` (default) | save, `/clear`, go on from the handoff |
| `/token-guard ask` | save, stop and ask you: a new session from the handoff, `/compact`, or go on here |
| `/token-guard` | shows which one is on |

The choice is kept for all sessions.

## Go on after your own `/clear`

Tell token-guard once which handoff files should go on by themselves:

```
/token-guard resume D:\work\my-app\my-app-handoff.md
```

From then on, when you type `/clear` in a session that worked with that file, the fresh conversation starts with it at once. Without this command nothing happens after your own `/clear`; `/token-guard resume` shows the list and `/token-guard resume off` empties it.

**Several projects at the same time do not mix.** Each session remembers its own handoff: the first `*handoff*.md` a conversation opens, or the last one it edits. Only looking at the handoff of another project, or an agent doing so, changes nothing. Esc stops a start you did not want.

Your own `/clear` does not save anything first, so the session is told that the file can be older than the last work and to compare it with the files on disk.

The cleared conversation is not lost: `/resume` lists it.

It is a request the model follows, not a forced stop. Esc still stops everything at once, and then nothing is cleared.

*The pictures are drawn examples; the exact look depends on your terminal.*

## Install

```
/plugin install token-guard --marketplace ksoru/token-guard
```

It needs a Claude Code version that supports hooks modules (written and tested on 2.1.357). There is nothing to set up. After an update, type `/reload-plugins` in sessions that are already open.

## Good to know

- **The number** is the main conversation's context, as Claude Code itself counts it. Subagents are not included.
- **It is refreshed** after every tool call and every turn, and goes to 0 at once on `/clear`.
- **Each level warns once.** After `/compact` or `/clear` the levels can warn again.
- **Why 350K?** With a 1M context, Claude Code compacted by itself at about 367K tokens in our sessions. The cap has to come first and leave room for saving. If yours compacts earlier, set `MAX` lower; it is the first value in `hooks/register.tsx`.
- **A session reopened above 350K** gets the stop message at its first tool call, not on opening.
- **Agents of a workflow** are not told directly; the session is asked to stop them.
- **Going on by itself keeps using tokens** without you. Your permission settings still apply to every step.
- It never blocks a tool and sends nothing over the network. Of your files it looks only at the date and size of a handoff; from tool calls it takes only the names of handoff files.

## Change the limits

Edit `MAX` and `LEVELS` at the top of [`hooks/register.tsx`](hooks/register.tsx). The messages are there too.

## Test

```
claude plugin validate .
claude plugin test .
```

Version 1.0 was a complete rewrite. The earlier version (successor sessions, mailbox, agent watcher) is in the history at `ca4367b`.

## License

[MIT](LICENSE)
