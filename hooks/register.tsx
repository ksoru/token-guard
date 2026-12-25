import { atom, read, update } from 'claude-code'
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

// How long the user can stop the automatic /clear.
const COUNTDOWN = 15

// What happens once the handoff is saved: `continue` = /clear, then go on from the handoff; `ask` = stop and ask the user.
type Mode = 'continue' | 'ask'

// The most a handoff should hold, in KB: about 5K tokens, read again by every session that starts from it.
const HANDOFF_KB = 20

// What the session reads at MAX. The steps are the user's own rule.
const SAVE = `The context of this session reached its cap of ${MAX / 1000}K tokens. The user set this rule in token-guard: stop now and save everything.
1. Start nothing new: no new step, agent, build or test. Leave the files you are editing in a consistent state.
2. Agents still running were just told to save their work and report. Collect their reports; stop every agent, workflow and background task that is still running (TaskStop, only those of this session) and look at what it left on disk.
3. Save all progress in the handoff file:
   - Use the one this session already works with: the handoff it was started from, read or wrote, or the one the project's instructions name. Otherwise look for a \`*handoff*.md\` in the root of the project you worked on. Of several, take the one of the work done in this session; never write into the handoff of other work. Worked on several projects: each gets its own part in its own file.
   - Update it in place and keep its structure, language and rules: what is done and proved, what is half done and where, uncommitted files, what each agent finished and did not finish, decisions, open questions of the user, the exact next step. Replace what is outdated instead of adding a newer block above it.
   - Keep it under ${HANDOFF_KB} KB, because every new session reads all of it; look at its real size after writing. When it is larger, move finished work, history and details word for word into an archive file (the project's own log if it has one, else \`<project>-history.md\` beside it; no "handoff" in a new archive's name). Always keep in the handoff: open work, the next step, the user's orders, limits, permissions and unanswered questions, and a link to the archive with the note "search it, never read it whole". Lose nothing: write the archive first, then shorten.
   - The same goes for other notes of your own that every session reads whole, such as progress or state files. Never shorten the user's own instructions (CLAUDE.md, rules, memory).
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

/** First prompt after the user's own /clear. path: the handoff the cleared conversation worked with. */
const resume = (path: string) =>
  `Resume the handoff ${path}: read it completely first, then continue at its next step. (Sent by token-guard: the user typed /clear and chose to go on from this file by itself.) The conversation was cleared without saving first, so the file can be older than the last work: compare it with the files on disk before you continue. The user's limits in the file still hold; ask again for anything it gives no permission for. If nothing is left to do, say so.`

// What each agent that was running at that moment reads after its next tool result.
const STOP_AGENT = `The session that started you reached its context cap and has to stop. Start nothing new. Leave your files in a consistent state, save unfinished findings to a file, and end now with a short report: what is done, what is not, which files, the next step.`

// Index in LEVELS of the level already announced. A reload or restart starts over, so it warns once more.
let announced = 0

// When the session was told to save in `continue` mode (ms); undefined = it was not, or that is over.
let savingSince: number | undefined

// Agents that were running when MAX was reached and have not read STOP_AGENT yet. Agents started after the user's answer are not in it.
// shortcut: agents of a workflow are in no list, so only the session itself stops them; add them if the engine ever lists them.
const toStop = new Set<string>()

// The handoff this session works with, as `norm` writes it. Every session runs its own copy of this module, so sessions never mix.
let lead: string | undefined
const LEAD = { plugin: 'token-guard', key: 'lead' } as const

// True until the conversation touches its first handoff: after /clear the user may turn to another project.
let isFresh = true

// True while token-guard itself clears at the cap; that way sends its own prompt.
let isClearing = false

// The handoff the countdown before the automatic /clear is for; undefined = none is running, or the user stopped it.
let waitingFor: string | undefined

// Counts the /clear of this session: a prompt meant for the conversation before must not reach the next one.
let conversation = 0

// What the band above the prompt draws.
const secondsLeft = atom({ plugin: 'token-guard', key: 'secondsLeft' } as const, null)

/** One spelling for D:\a\b, D:/a/b and Git Bash's /d/a/b. */
const norm = (path: string) =>
  path.trim().replace(/\\/g, '/').replace(/^\/([a-z])\//i, '$1:/').replace(/\/\.\//g, '/').toLowerCase()

/** The handoff files (`*handoff*.md`) a tool call names, with their full path. cwd: the session's folder. */
export function handoffsIn(call: Record<string, unknown>, cwd: string): string[] {
  const text = (key: string) => (typeof call[key] === 'string' ? (call[key] as string) : '')
  const command = text('command') || text('cmd')
  const found = command
    ? [...command.matchAll(/"([^"\n]*handoff[^"\n]*\.md)"|'([^'\n]*handoff[^'\n]*\.md)'|([^\s"'`;|<>()=]*handoff[^\s"'`;|<>()=]*\.md)(?![\w-])/gi)].map(m => ({
        path: m[1] ?? m[2] ?? m[3]!,
        // A relative name belongs to the last folder the command went to before it.
        cd: [...command.slice(0, m.index).matchAll(/(?:^|[\s;&(])(?:cd|Set-Location)\s+("[^"]+"|'[^']+'|[^\s;&|]+)/gi)].at(-1)?.[1],
      }))
    : [{ path: text('file_path'), cd: undefined }].filter(f => /handoff[^\\/]*\.md$/i.test(f.path))
  return found
    .filter(f => !/[*?[\]$|]/.test(f.path)) // a pattern or a variable, not a name
    .map(f => {
      const path = norm(f.path)
      if (/^([a-z]:)?\//.test(path)) return path
      return norm(`${norm(f.cd?.replace(/["']/g, '') ?? (text('cwd') || cwd)).replace(/\/$/, '')}/${path}`)
    })
}

/** Follows the handoff of this session: the first one a conversation touches, then any other one it edits. A mere look at the handoff of other work changes nothing. */
async function follow($: EngineInterface, call: Record<string, unknown>, tool = call.tool): Promise<void> {
  const isEdit = tool === 'Edit' || tool === 'Write'
  if (!isFresh && !isEdit) return
  const path = handoffsIn(call, await $.session.cwd())[0]
  if (path === undefined) return
  isFresh = false
  if (path === lead) return
  lead = path
  await $.state.set(LEAD, path)
}

/** The handoffs that go on by themselves after the user's own /clear, as the user typed them. */
async function readResumed($: EngineInterface): Promise<string[]> {
  const list = await $.store.get('resume').catch(() => undefined)
  return Array.isArray(list) ? list.filter(p => typeof p === 'string') : []
}

/** The user's choice, kept across sessions. Anything but `ask` is the default. */
async function readMode($: EngineInterface): Promise<Mode> {
  return (await $.store.get('mode').catch(() => undefined)) === 'ask' ? 'ask' : 'continue'
}

/**
 * Sends a prompt; when it does not arrive the user sees `trouble`. The engine refuses it while a tool call is held, and a timer can
 * run before that is over (seen live), so a refused one is tried again for ten minutes, or until a /clear. One that a hook dropped is not.
 */
async function submit($: EngineInterface, text: string, trouble: string): Promise<void> {
  const asked = conversation
  for (let tries = 1; tries <= 1200 && asked === conversation; tries++) {
    try {
      const sent = await $.prompt.submit({ text, wait: false })
      if (sent.drop === undefined) return
      break
    } catch (error) {
      if (tries === 1) $.ui.log(`Prompt refused, trying again: ${error}`, { to: 'debug' })
      await $.clock.sleep(500)
    }
  }
  if (asked === conversation) $.ui.toast(trouble, { timeoutMs: 30_000 })
}

/** Ends a running countdown without clearing. The path stays in the transcript, for a session the user starts by hand. */
async function stopCountdown($: EngineInterface): Promise<void> {
  const path = waitingFor
  if (path === undefined) return
  waitingFor = undefined
  $.ui.log(`Stopped, nothing is cleared. The handoff is saved. To go on in a new session, type there: go on from ${path}`)
  await update($, secondsLeft, () => null)
}

/** Shows the countdown. Resolves true when it ran out, false when it was stopped. */
async function countDown($: EngineInterface, path: string): Promise<boolean> {
  waitingFor = path
  for (let left = COUNTDOWN; left > 0 && waitingFor !== undefined; left--) {
    await update($, secondsLeft, () => left).catch(() => undefined) // not drawn is no reason to stay at the cap
    await $.clock.sleep(1000)
  }
  if (waitingFor === undefined) return false
  waitingFor = undefined
  await update($, secondsLeft, () => null).catch(() => undefined)
  return true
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
  if (!(await countDown($, path))) return
  isClearing = true
  try {
    await $.command.run({ command: 'clear' })
  } catch {
    $.ui.toast(`Could not clear. Type /clear, then: go on from ${path}`, { timeoutMs: 60_000 })
    return
  } finally {
    isClearing = false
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
      argumentHint: 'continue | ask | resume <handoff file> | resume off',
    })
    await update($, secondsLeft, () => null) // a reload during the countdown ended its timer
    lead ??= (await $.state.get(LEAD)).value
    if (lead === undefined) {
      // Installed or updated while the session was open: what it worked with stands in its conversation.
      const rows = await $.session.messages().catch(() => [])
      for (const row of Array.isArray(rows) ? rows : [])
        for (const use of row.toolUses ?? []) await follow($, use.input as Record<string, unknown>, use.tool)
    }
    await refresh($, true)
    return started
  }).catch(($, e, next) => next(e))

  // /token-guard shows the choice, /token-guard continue | ask changes it.
  on('command.run', { command: 'token-guard' }, async ($, e) => {
    const wanted = e.args.trim().toLowerCase()
    if (/^resume\b/.test(wanted)) {
      const path = e.args.trim().slice('resume'.length).trim().replace(/^["']|["']$/g, '')
      if (path.toLowerCase() === 'off') await $.store.set('resume', [])
      else if (path !== '') {
        const file = await $.fs.stat(path).catch(() => undefined)
        if (file?.kind !== 'file' || !/^([a-z]:)?\//.test(norm(path)) || !/handoff[^/]*\.md$/.test(norm(path)))
          return { text: `Not added. Give the full path of an existing handoff file (its name holds "handoff" and ends with .md): ${path}` }
        const others = (await readResumed($)).filter(p => norm(p) !== norm(path))
        await $.store.set('resume', [...others, path])
      }
      const list = await readResumed($)
      return { text: list.length === 0 ? 'After your own /clear nothing is resumed.' : `After your own /clear, a session that worked with one of these goes on from it:\n${list.join('\n')}` }
    }
    if (wanted === 'continue' || wanted === 'ask') await $.store.set('mode', wanted)
    else if (wanted !== '') return { text: `"${wanted}" is unknown. Use: /token-guard continue, ask, or resume <handoff file>` }
    const mode = await readMode($)
    if (mode === 'ask') savingSince = undefined
    return {
      text:
        mode === 'continue'
          ? `At ${MAX / 1000}K tokens: save the handoff, /clear, and go on by itself. To be asked instead: /token-guard ask`
          : `At ${MAX / 1000}K tokens: save the handoff, stop and ask you. To go on by itself: /token-guard continue`,
    }
  })

  // The countdown. Its button: a click, or the key 1 while the prompt is empty.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const left = await read($, secondsLeft)
    if (left === null) return next(e)
    const { Box, Button, Text } = $.ui.resolve(e)
    return (
      <Box gap={1}>
        <Text>Handoff saved. /clear and go on in {left} s</Text>
        <Button key="stop" hotkey="1" label="Stop (1)" onPress={() => stopCountdown($)} />
      </Box>
    )
  })

  // A message of the user during the countdown: they take over, and /clear must not hit the turn it starts.
  on('prompt.submit', async ($, e, next) => {
    if (['composer', 'bridge', 'sdk'].includes(e.origin?.kind)) await stopCountdown($)
    return next(e)
  }).catch(($, e, next) => next(e))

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
      conversation += 1
      savingSince = undefined
      if (!isClearing) await stopCountdown($) // the user's own /clear during the countdown
      toStop.clear()
      isFresh = true
      draw($, 0, LEVELS[0]!.mark)
    }
    return next(e)
  }).catch(($, e, next) => next(e))

  // The new conversation after /clear. Only a handoff the user chose with /token-guard resume goes on by itself.
  on('classic.SessionStart', async ($, e, next) => {
    const started = await next(e)
    if (e.source !== 'clear' || isClearing || lead === undefined) return started
    await $.state.set(LEAD, lead) // the cleared conversation may have taken it along
    const path = (await readResumed($)).find(p => norm(p) === lead)
    if (path !== undefined) $.clock.after(0, () => submit($, resume(path), `Cleared. Type: resume the handoff ${path}`))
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
    if (e.agentId === undefined && ran.deny === undefined) await follow($, e as never)
    // A refused call carries no context: the agent is told after its next one.
    if (e.agentId === undefined || ran.deny !== undefined || !toStop.delete(e.agentId)) return ran
    return { ...ran, context: [...(ran.context ?? []), STOP_AGENT] }
  }).catch(($, e, next) => next(e))
}
