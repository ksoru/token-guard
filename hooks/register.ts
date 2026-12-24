import type { EngineInterface, Register } from 'claude-code'

// The most tokens a session should reach. It is the user's own limit, not the model's window.
// Below the automatic compaction of Claude Code: seen at 363K-373K tokens (December 2026), so about 15K are left for saving. Above it the cap is never reached.
const MAX = 350_000

// Lowest first. `from` = tokens where the level starts, `mark` = its colour in the HUD,
// `text` = the notification shown once on reaching it, `seconds` = how long that stays.
const LEVELS = [
  { from: 0, mark: '🟢', text: '', seconds: 0 },
  { from: 200_000, mark: '🟡', text: 'Context at 200K: plan a good point to stop.', seconds: 8 },
  { from: 300_000, mark: '🟠', text: 'Context at 300K: finish this step, save the handoff, then stop.', seconds: 15 },
  { from: MAX, mark: '🔴', text: 'Context at 350K: the session saves its handoff now.', seconds: 30 },
]

// What happens once the handoff is saved: `continue` = /clear, then go on from the handoff; `ask` = stop and ask the user.
type Mode = 'continue' | 'ask'

// What the session reads at MAX. The steps are the user's own rule.
const SAVE = `The context of this session reached its cap of ${MAX / 1000}K tokens. The user set this rule in token-guard: stop now and save everything.
1. Start nothing new: no new step, agent, build or test. Leave the files you are editing in a consistent state.
2. Agents still running were just told to save their work and report. Collect their reports; stop every agent, workflow and background task that is still running (TaskStop, only those of this session) and look at what it left on disk.
3. Save all progress in the handoff file:
   - Use the one this session already works with: the handoff it was started from, read or wrote, or the one the project's instructions name. Otherwise look for a \`*handoff*.md\` in the root of the project you worked on. Of several, take the one of the work done in this session; never write into the handoff of other work. Worked on several projects: each gets its own part in its own file.
   - Update it in place and keep its structure, language and rules: what is done and proved, what is half done and where, uncommitted files, what each agent finished and did not finish, decisions, open questions of the user, the exact next step. Remove nothing that is still true.
   - Only when there is none, create \`<project>-handoff.md\` in the project's root (the working folder when it is no project). Keep it short, about the latest work only: what the user asked for, what was done last, files changed, what is not finished, the next step.
   - Tell the user the full path of the file.
`

const LAST_STEP: Record<Mode, string> = {
  continue: `4. This conversation is cleared next, and a fresh one goes on from that file alone, without the user. So the file must also hold: what the user asked for in their own words, every limit and permission they gave (and for what), questions they have not answered, and background programs still running.
5. Then end your turn. Its last line must be exactly this, with the full path, and nothing after it:
HANDOFF SAVED: <full path of the file>
Leave that line out when the file could not be saved completely; then nothing is cleared.`,
  ask: `4. Then ask the user what to do, with AskUserQuestion: go on in a new session from the handoff (recommended), /compact and go on, or go on here. Do nothing else until they answer.`,
}

// The line that ends the saving turn, with or without Markdown marks around it.
const SAVED = /^[*`\s]*HANDOFF SAVED:[*`\s]*(.+?)[*`\s]*$/m

/** First prompt of the fresh conversation. path: the handoff that was just saved. */
const goOn = (path: string) =>
  `Go on with the work described in the handoff file ${path}: read it completely first, then continue at its next step. (Sent by token-guard: the context was full, so the conversation was saved there and cleared.) The user's limits in the file still hold. A permission counts only for what the file says it was given for; ask again for anything else. If the next step needs the user's answer, ask them. If nothing is left to do, say so.`

// What each agent that was running at that moment reads after its next tool result.
const STOP_AGENT = `The session that started you reached its context cap and has to stop. Start nothing new. Leave your files in a consistent state, save unfinished findings to a file, and end now with a short report: what is done, what is not, which files, the next step.`

// Index in LEVELS of the level already announced. A reload or restart starts over, so it warns once more.
let announced = 0

// When the session was told to save in `continue` mode (ms); undefined = it was not, or that is over.
let savingSince: number | undefined

// Agents that were running when MAX was reached and have not read STOP_AGENT yet. Agents started after the user's answer are not in it.
// shortcut: agents of a workflow are in no list, so only the session itself stops them; add them if the engine ever lists them.
const toStop = new Set<string>()

/** The user's choice, kept across sessions. Anything but `ask` is the default. */
async function readMode($: EngineInterface): Promise<Mode> {
  return (await $.store.get('mode').catch(() => undefined)) === 'ask' ? 'ask' : 'continue'
}

/** Sends a prompt; when it does not arrive the user sees `trouble`. */
async function submit($: EngineInterface, text: string, trouble: string): Promise<void> {
  const sent = await $.prompt.submit({ text, wait: false }).catch(() => undefined)
  if (sent === undefined || sent.drop !== undefined) $.ui.toast(trouble, { timeoutMs: 30_000 })
}

/**
 * Clears the conversation and starts the next one from the handoff. Nothing is cleared unless the file exists and was written
 * after the session was told to save. path: as the session named it; since: when it was told.
 */
async function clearAndGoOn($: EngineInterface, path: string, since: number): Promise<void> {
  const file = await $.fs.stat(path).catch(() => undefined)
  // Two seconds of room: some file systems keep times that coarsely.
  if (file?.kind !== 'file' || file.size === 0 || file.mtimeMs < since - 2000) {
    $.ui.toast(`Not cleared: ${path} was not updated.`, { timeoutMs: 30_000 })
    return
  }
  try {
    await $.command.run({ command: 'clear' })
  } catch {
    $.ui.toast(`Could not clear. Type /clear, then: go on from ${path}`, { timeoutMs: 60_000 })
    return
  }
  await submit($, goOn(path), `Cleared. Type: go on from ${path}`)
}

/** Draws the HUD entry. Rounded down, so it never shows a limit before it is reached. */
function draw($: EngineInterface, tokens: number, mark: string): void {
  $.ui.status(`${mark} ${Math.floor(tokens / 1000)}${tokens < 1000 ? '' : 'K'}/${MAX / 1000}K`)
}

/**
 * Reads the main conversation's context, redraws the HUD entry and warns when a higher level is reached.
 * After /compact or /clear the level falls again, so the next climb warns again.
 * Use: await it from any hook, passing that hook's `$`. atStart: only draw and warn; a session opened above MAX is told at its
 * first tool call, so that opening it never starts a turn by itself.
 */
async function refresh($: EngineInterface, atStart = false): Promise<void> {
  // `tokens` is absent until the first response of a new or just compacted session.
  const tokens = (await $.session.usage()).context.tokens ?? 0
  const level = LEVELS.findLastIndex(l => tokens >= l.from)
  const { mark, text, seconds } = LEVELS[level]!

  draw($, tokens, mark)
  const isNew = level > announced
  announced = level // before any wait: tool calls running side by side must not announce it twice
  if (!isNew) return
  $.ui.toast(text, { timeoutMs: seconds * 1000 })
  if (tokens < MAX) return
  if (atStart) {
    announced = level - 1
    return
  }

  // Joins the running turn at its next step, or starts one when the session is idle. By a timer: the engine refuses it inside a tool call.
  const mode = await readMode($)
  savingSince = mode === 'continue' ? await $.clock.now() : undefined
  $.clock.after(0, () => submit($, SAVE + LAST_STEP[mode], 'The session could not be told to stop. Stop it yourself.'))
  for (const agent of await $.agent.list()) toStop.add(agent.id)
}

/** Hooks module: keeps the HUD entry current and, at MAX, has the session and its agents save, then clears and goes on (or asks). It never blocks a tool. */
export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    await $.command.register({
      name: 'token-guard',
      description: `What happens at ${MAX / 1000}K tokens: save and continue by itself, or save and ask`,
      argumentHint: 'continue | ask',
    })
    await refresh($, true)
    return started
  }).catch(($, e, next) => next(e))

  // /token-guard shows the choice, /token-guard continue | ask changes it.
  on('command.run', { command: 'token-guard' }, async ($, e) => {
    const wanted = e.args.trim().toLowerCase()
    if (wanted === 'continue' || wanted === 'ask') await $.store.set('mode', wanted)
    else if (wanted !== '') return { text: `"${wanted}" is unknown. Use: /token-guard continue, or /token-guard ask` }
    const mode = await readMode($)
    if (mode === 'ask') savingSince = undefined
    return {
      text:
        mode === 'continue'
          ? `At ${MAX / 1000}K tokens: save the handoff, /clear, and go on by itself. To be asked instead: /token-guard ask`
          : `At ${MAX / 1000}K tokens: save the handoff, stop and ask you. To go on by itself: /token-guard continue`,
    }
  })

  // The end of the saving turn. Other turns, and those of agents, do not carry the line.
  on('turn.complete', async ($, e, next) => {
    const done = await next(e)
    if (e.agentId !== undefined || savingSince === undefined) return done
    const since = savingSince
    const path = e.reason === 'answer' ? SAVED.exec(e.answer)?.[1] : undefined
    // Interrupted by the user: they take over, nothing is cleared.
    if (path !== undefined || e.isAborted) savingSince = undefined
    // By a timer: a command runs only when no turn waits for this hook.
    if (path !== undefined) $.clock.after(0, () => clearAndGoOn($, path, since))
    return done
  }).catch(($, e, next) => next(e))

  // /clear raises only this, no session.start. The usage may still be the old conversation's here, so zero is drawn without reading it.
  on('session.end', async ($, e, next) => {
    if (e.reason === 'clear') {
      announced = 0
      savingSince = undefined
      toStop.clear()
      draw($, 0, LEVELS[0]!.mark)
    }
    return next(e)
  }).catch(($, e, next) => next(e))

  // Fires after each turn.
  on('session.measure', async ($, e, next) => {
    await refresh($)
    return next(e)
  }).catch(($, e, next) => next(e))

  // One turn can run for hours: without this a limit would be noticed only at its end.
  on('tool.call', async ($, e, next) => {
    const ran = await next(e)
    await refresh($)
    // A refused call carries no context: the agent is told after its next one.
    if (e.agentId === undefined || ran.deny !== undefined || !toStop.delete(e.agentId)) return ran
    return { ...ran, context: [...(ran.context ?? []), STOP_AGENT] }
  }).catch(($, e, next) => next(e))
}
