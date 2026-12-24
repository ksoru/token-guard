import type { EngineInterface, Register } from 'claude-code'

// The most tokens a session should reach. It is the user's own limit, not the model's window.
// Below the automatic compaction of Claude Code: seen at 363K-373K tokens (December 2026), so about 45K are left for saving. Above it the cap is never reached.
const MAX = 320_000

// Lowest first. `from` = tokens where the level starts, `mark` = its colour in the HUD,
// `text` = the notification shown once on reaching it, `seconds` = how long that stays.
const LEVELS = [
  { from: 0, mark: '🟢', text: '', seconds: 0 },
  { from: 200_000, mark: '🟡', text: 'Context at 200K: plan a good point to stop.', seconds: 8 },
  { from: 300_000, mark: '🟠', text: 'Context at 300K: finish this step, save the handoff, then stop.', seconds: 15 },
  { from: MAX, mark: '🔴', text: 'Context at 320K: the session is told to stop, save the handoff and ask you.', seconds: 30 },
]

// What the session reads at MAX. The steps are the user's own rule.
const STOP = `The context of this session reached its cap of ${MAX / 1000}K tokens. The user set this rule in token-guard: stop now, save everything, then ask.
1. Start nothing new: no new step, agent, build or test. Leave the files you are editing in a consistent state.
2. Agents still running were just told to save their work and report. Collect their reports; stop every agent, workflow and background task that is still running (TaskStop, only those of this session) and look at what it left on disk.
3. Save all progress in the handoff file:
   - Use the one this session already works with: the handoff it was started from, read or wrote, or the one the project's instructions name. Otherwise look for a \`*handoff*.md\` in the root of the project you worked on. Of several, take the one of the work done in this session; never write into the handoff of other work. Worked on several projects: each gets its own part in its own file.
   - Update it in place and keep its structure, language and rules: what is done and proved, what is half done and where, uncommitted files, what each agent finished and did not finish, decisions, open questions of the user, the exact next step. Remove nothing that is still true.
   - Only when there is none, create \`<project>-handoff.md\` in the project's root (the working folder when it is no project). Keep it short, about the latest work only: what the user asked for, what was done last, files changed, what is not finished, the next step.
   - Tell the user the full path of the file.
4. Then ask the user what to do, with AskUserQuestion: go on in a new session from the handoff (recommended), /compact and go on, or go on here. Do nothing else until they answer.`

// What each agent that was running at that moment reads after its next tool result.
const STOP_AGENT = `The session that started you reached its context cap and has to stop. Start nothing new. Leave your files in a consistent state, save unfinished findings to a file, and end now with a short report: what is done, what is not, which files, the next step.`

// Index in LEVELS of the level already announced. A reload or restart starts over, so it warns once more.
let announced = 0

// Agents that were running when MAX was reached and have not read STOP_AGENT yet. Agents started after the user's answer are not in it.
// shortcut: agents of a workflow are in no list, so only the session itself stops them; add them if the engine ever lists them.
const toStop = new Set<string>()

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

  // Rounded down, so the HUD never shows a limit before it is reached.
  $.ui.status(`${mark} ${Math.floor(tokens / 1000)}${tokens < 1000 ? '' : 'K'}/${MAX / 1000}K`)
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
  $.clock.after(0, async () => {
    const sent = await $.prompt.submit({ text: STOP, wait: false }).catch(() => undefined)
    if (sent === undefined || sent.drop !== undefined) $.ui.toast('The session could not be told to stop. Stop it yourself.', { timeoutMs: 30_000 })
  })
  for (const agent of await $.agent.list()) toStop.add(agent.id)
}

/** Hooks module: keeps the HUD entry current and, at MAX, tells the session and its agents to stop and save. It never blocks a tool. */
export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    await refresh($, true)
    return started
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
