import { expect, mock, test } from 'claude-code/testing'
import { handoffsIn } from '../hooks/register'

// Runs one session through a list of context sizes, one tool call each, and checks HUD and warnings.
test('HUD follows the context and each limit warns once', async ($, on) => {
  const clock = mock.clock(on)
  mock.store(on)
  on('session.cwd', () => ({ value: 'C:\\Users\\me' }))
  let tokens: number | undefined
  let hud: string | undefined
  const warnings: string[] = []
  on('session.usage', () => ({
    value: { startedAt: 0, context: { tokens, window: 1_000_000 }, rateLimits: [] },
  }))
  on('ui.status', (_, e) => {
    hud = e.text
    return { value: undefined }
  })
  on('ui.toast', (_, e) => {
    warnings.push(/\d+K/.exec(e.text ?? '')![0])
    return { value: undefined }
  })
  const told: string[] = []
  on('prompt.submit', (_, e) => {
    told.push(e.text)
    return { text: e.text }
  })
  on('agent.list', () => ({ value: [] }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.messages', () => ({ value: [] }))
  on('command.register', (_, e) => ({ value: { command: e.name } }) as never)
  on('tool.call', () => ({ result: {} }))

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  expect(hud).toBe('🟢 0/350K')

  // [tokens, HUD, all warnings so far]
  const steps: [number | undefined, string, string][] = [
    [142_300, '🟢 142K/350K', ''],
    [199_999, '🟢 199K/350K', ''],
    [200_000, '🟡 200K/350K', '200K'],
    [250_000, '🟡 250K/350K', '200K'],
    [300_000, '🟠 300K/350K', '200K 300K'],
    [355_000, '🔴 355K/350K', '200K 300K 350K'],
    [undefined, '🟢 0/350K', '200K 300K 350K'], // after /compact or /clear
    [310_000, '🟠 310K/350K', '200K 300K 350K 300K'], // a jump shows only the highest level
  ]
  for (const [now, text, warned] of steps) {
    tokens = now
    await $.tool.call({ tool: 'Bash', command: 'ls' })
    await clock.advance(0)
    expect(hud).toBe(text)
    expect(warnings.join(' ')).toBe(warned)
    expect(told.length).toBe(warned.includes('350K') ? 1 : 0) // only the cap speaks to the session, once
  }
  expect(told[0]).toMatch(/already works with/)
  expect(told[0]).toMatch(/Only when there is none, create `<project>-handoff.md`/)
})

// Agents running at the cap are told once; the main loop and an agent started later are not.
test('running agents are told to save and stop', async ($, on) => {
  mock.clock(on)
  mock.store(on)
  on('session.cwd', () => ({ value: 'C:\\Users\\me' }))
  let tokens = 100_000
  on('session.usage', () => ({
    value: { startedAt: 0, context: { tokens, window: 1_000_000 }, rateLimits: [] },
  }))
  on('ui.status', () => ({ value: undefined }))
  on('ui.toast', () => ({ value: undefined }))
  on('prompt.submit', (_, e) => ({ text: e.text }))
  on('agent.list', () => ({ value: [{ id: 'a1' }, { id: 'a2' }] }) as never)
  on('tool.call', () => ({ result: {}, context: ['kept'] }))
  const call = async (agentId?: string) =>
    (await $.tool.call({ tool: 'Bash', command: 'ls', agentId } as never)).context?.length

  expect(await call('a1')).toBe(1)
  tokens = 350_000
  expect(await call()).toBe(1)
  expect(await call('a1')).toBe(2)
  expect(await call('a1')).toBe(1)
  expect(await call('a2')).toBe(2)
  expect(await call('later')).toBe(1)
})

// Opening a session that is already above the cap warns, but starts no turn; its first tool call tells it.
test('a resumed session above the cap is told at its first tool call', async ($, on) => {
  const clock = mock.clock(on)
  mock.store(on)
  on('session.cwd', () => ({ value: 'C:\\Users\\me' }))
  let told = 0
  on('session.usage', () => ({
    value: { startedAt: 0, context: { tokens: 450_000, window: 1_000_000 }, rateLimits: [] },
  }))
  on('ui.status', () => ({ value: undefined }))
  on('ui.toast', () => ({ value: undefined }))
  on('prompt.submit', (_, e) => {
    told += 1
    return { text: e.text }
  })
  on('agent.list', () => ({ value: [] }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.messages', () => ({ value: [] }))
  on('command.register', (_, e) => ({ value: { command: e.name } }) as never)
  on('tool.call', () => ({ result: {} }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  expect(told).toBe(0)
  await $.tool.call({ tool: 'Bash', command: 'ls' })
  await $.tool.call({ tool: 'Bash', command: 'ls' })
  await clock.advance(0)
  expect(told).toBe(1)
})

// A failure in the mod must never cost the tool its result.
test('a tool call survives a failing usage reading', async ($, on) => {
  mock.clock(on)
  mock.store(on)
  on('session.cwd', () => ({ value: 'C:\\Users\\me' }))
  let runs = 0
  on('session.usage', () => {
    throw new Error('no reading')
  })
  on('tool.call', () => {
    runs += 1
    return { result: { ok: true } }
  })
  const ran = await $.tool.call({ tool: 'Bash', command: 'ls' })
  expect(ran.isError).toBeUndefined()
  expect(runs).toBe(1)
})

/** A session with the cap reached on request. calls: what the mod did, in order; file: what the handoff on disk looks like. */
function session(on: Parameters<Parameters<typeof test>[1]>[1]) {
  const s = {
    clock: mock.clock(on),
    tokens: 100_000,
    hud: '',
    toasts: [] as string[],
    calls: [] as string[],
    refusals: 0, // how often the engine refuses a prompt before it takes one
    file: { kind: 'file', size: 10, mtimeMs: Number.MAX_SAFE_INTEGER },
  }
  mock.store(on)
  on('session.cwd', () => ({ value: 'C:\\Users\\me' }))
  on('session.usage', () => ({
    value: { startedAt: 0, context: { tokens: s.tokens, window: 1_000_000 }, rateLimits: [] },
  }))
  on('ui.status', (_, e) => {
    s.hud = e.text ?? ''
    return { value: undefined }
  })
  on('ui.toast', (_, e) => {
    s.toasts.push(e.text ?? '')
    return { value: undefined }
  })
  on('prompt.submit', (_, e) => {
    if (s.refusals-- > 0) throw new Error('inside a tool call')
    s.calls.push(e.text)
    return { text: e.text }
  })
  on('command.run', (_, e) => {
    s.calls.push(`/${e.command}`)
    return { text: '' }
  })
  on('fs.stat', () => ({ value: s.file }) as never)
  on('agent.list', () => ({ value: [] }))
  on('tool.call', () => ({ result: {} }))
  on('turn.complete', (_, e) => ({ text: e.answer }) as never)
  on('session.end', (_, e) => ({ sessionId: e.sessionId }))
  on('classic.SessionStart', () => ({}))
  return s
}
const SAVED_LINE = 'All saved.\nHANDOFF SAVED: C:\\my work\\app-handoff.md'
const complete = (answer: string, more: object = {}) =>
  ({ reason: 'answer', answer, isAborted: false, ...more }) as never
const end = (reason: string) => ({ reason, sessionId: 'old', resume: { id: 'old' } }) as never

test('/clear sets the counter to zero at once, and the levels warn again', async ($, on) => {
  const s = session(on)
  s.tokens = 320_000
  await $.tool.call({ tool: 'Bash', command: 'ls' })
  expect(s.hud).toBe('🟠 320K/350K')
  await $.session.end(end('logout'))
  expect(s.hud).toBe('🟠 320K/350K')
  await $.session.end(end('clear')) // the usage still answers with the old conversation
  expect(s.hud).toBe('🟢 0/350K')
  await $.tool.call({ tool: 'Bash', command: 'ls' })
  expect(s.toasts.length).toBe(2)
})

test('a /clear by the user while saving ends the saving', async ($, on) => {
  const s = session(on)
  s.tokens = 350_000
  await $.tool.call({ tool: 'Bash', command: 'ls' })
  await s.clock.advance(0)
  await $.session.end(end('clear'))
  await $.turn.complete(complete(SAVED_LINE))
  await s.clock.advance(0)
  expect(s.calls.length).toBe(1)
})

test('continue: saved, cleared, and the next conversation starts from the file', async ($, on) => {
  const s = session(on)
  s.tokens = 350_000
  await $.tool.call({ tool: 'Bash', command: 'ls' })
  await s.clock.advance(0)
  expect(s.calls[0]).toMatch(/HANDOFF SAVED:/)
  expect(s.calls[0]).toMatch(/under 20 KB/) // the size rule reaches the session, with its number
  await $.turn.complete(complete(SAVED_LINE, { agentId: 'a1' })) // an agent's answer counts for nothing
  await s.clock.advance(0)
  expect(s.calls.length).toBe(1)
  await $.turn.complete(complete(SAVED_LINE))
  await s.clock.advance(0)
  for (let i = 0; i < 14; i++) await s.clock.advance(1000)
  await s.clock.advance(900)
  expect(s.calls.length).toBe(1) // the countdown is still running
  await s.clock.advance(100)
  expect(s.calls[1]).toBe('/clear')
  expect(s.calls[2]).toMatch(/handoff file C:\\my work\\app-handoff\.md:/)
  await $.turn.complete(complete(SAVED_LINE)) // only once
  await s.clock.advance(0)
  expect(s.calls.length).toBe(3)
})

test('a refused prompt is sent again, and the user is told when none arrives', async ($, on) => {
  const s = session(on)
  const reach = async (refusals: number) => {
    s.calls.length = 0
    s.tokens = 0
    await $.tool.call({ tool: 'Bash', command: 'ls' })
    s.refusals = refusals
    s.tokens = 350_000
    await $.tool.call({ tool: 'Bash', command: 'ls' })
  }
  const wait = async (tries: number) => {
    for (let i = 0; i < tries; i++) await s.clock.advance(500)
  }
  await reach(3)
  await wait(5)
  expect(s.calls.length).toBe(1)
  expect(s.toasts.join()).not.toMatch(/could not be told/)
  await reach(20)
  await wait(5)
  await $.session.end(end('clear')) // a prompt still waiting must not reach the next conversation
  await wait(30)
  expect(s.calls.length).toBe(0)
  expect(s.toasts.join()).not.toMatch(/could not be told/)
  await reach(9999)
  await wait(1201)
  expect(s.calls.length).toBe(0)
  expect(s.toasts.at(-1)).toMatch(/could not be told/)
})

test('the countdown: the button, a message or a /clear of the user stops it, a task notification does not', async ($, on) => {
  const s = session(on)
  const logs: string[] = []
  on('ui.log', (_, e) => {
    logs.push(e.text)
    return { value: undefined }
  })
  const BAND = {
    plugin: 'token-guard',
    surface: 'terminal',
    component: 'AbovePrompt',
    props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 10, bodyColumns: 80, scroll: { offset: 0, bodyRows: 9 }, view: {} },
  } as never
  /** Reaches the cap, saves, and stands one second into the countdown. */
  const count = async () => {
    s.tokens = 0
    await $.tool.call({ tool: 'Bash', command: 'ls' })
    s.tokens = 350_000
    await $.tool.call({ tool: 'Bash', command: 'ls' })
    await s.clock.advance(0)
    await $.turn.complete(complete(SAVED_LINE))
    await s.clock.advance(0)
    await s.clock.advance(1000)
    s.calls.length = 0
  }
  const rest = async () => {
    for (let i = 0; i < 15; i++) await s.clock.advance(1000)
    return s.calls.filter(c => c === '/clear').length
  }

  await count()
  const ui = await $.ui.mount(BAND)
  await ui.press({ key: 'stop' })
  expect(await ui.find({ type: 'Button' })).toBeUndefined()
  await ui.unmount()
  expect(await rest()).toBe(0)
  expect(logs.join()).toMatch(/go on from C:\\my work\\app-handoff\.md$/)

  await count()
  await $.prompt.submit({ text: 'wait', origin: { kind: 'composer' } } as never)
  expect(await rest()).toBe(0)

  await count()
  await $.session.end(end('clear'))
  expect(await rest()).toBe(0)
  expect(logs.length).toBe(3)

  await count()
  await $.prompt.submit({ text: 'done', origin: { kind: 'task-notification' } } as never)
  expect(await rest()).toBe(1)
  expect(logs.length).toBe(3)
})

test('continue: nothing is cleared without a freshly saved file', async ($, on) => {
  const s = session(on)
  const reach = async () => {
    s.calls.length = 0
    s.tokens = 0
    await $.tool.call({ tool: 'Bash', command: 'ls' })
    s.tokens = 350_000
    await $.tool.call({ tool: 'Bash', command: 'ls' })
    await s.clock.advance(0)
  }
  await s.clock.advance(100_000)
  await reach()
  await $.turn.complete(complete('Could not save.')) // no line
  await s.clock.advance(0)
  expect(s.calls.length).toBe(1)
  await reach()
  await $.turn.complete(complete(SAVED_LINE, { reason: 'aborted', isAborted: true })) // stopped by the user
  await $.turn.complete(complete(SAVED_LINE))
  await s.clock.advance(0)
  expect(s.calls.length).toBe(1)
  for (const file of [
    { kind: 'file', size: 10, mtimeMs: 1 }, // not updated
    { kind: 'file', size: 0, mtimeMs: Number.MAX_SAFE_INTEGER }, // empty
    { kind: 'dir', size: 10, mtimeMs: Number.MAX_SAFE_INTEGER },
  ]) {
    s.file = file
    await reach()
    await $.turn.complete(complete(SAVED_LINE))
    await s.clock.advance(0)
    expect(s.calls.length).toBe(1)
    expect(s.toasts.at(-1)).toMatch(/Not cleared/)
  }
})

test('/token-guard ask: the session asks and nothing is cleared', async ($, on) => {
  const s = session(on)
  const command = async (args: string) =>
    (await $.command.run({ command: 'token-guard', args } as never)).text
  expect(await command('')).toMatch(/go on by itself\. To be asked/)
  expect(await command('nonsense')).toMatch(/unknown/)
  expect(await command('ask')).toMatch(/stop and ask you/)
  s.tokens = 350_000
  await $.tool.call({ tool: 'Bash', command: 'ls' })
  await s.clock.advance(0)
  expect(s.calls[0]).toMatch(/AskUserQuestion/)
  await $.turn.complete(complete(SAVED_LINE))
  await s.clock.advance(0)
  expect(s.calls.length).toBe(1)
  expect(await command('continue')).toMatch(/go on by itself\. To be asked/)
})

test('the handoff a tool call names, in every spelling', () => {
  const at = (call: object) => handoffsIn(call as never, 'D:\\Dev\\app').join(' ')
  expect(at({ file_path: 'D:\\Dev\\winri-lead\\winri-handoff.md' })).toBe('d:/dev/winri-lead/winri-handoff.md')
  expect(at({ file_path: 'D:\\Dev\\notes.md' })).toBe('')
  expect(at({ command: 'cd /d/Dev/winri-lead && git status; cat winri-handoff.md' })).toBe('d:/dev/winri-lead/winri-handoff.md')
  expect(at({ command: 'cat /d/Dev/ai_studio/handoff.md | head' })).toBe('d:/dev/ai_studio/handoff.md')
  expect(at({ command: 'Get-Content "D:\\My Work\\a-handoff.md"' })).toBe('d:/my work/a-handoff.md')
  expect(at({ command: 'cat ./app-handoff.md' })).toBe('d:/dev/app/app-handoff.md')
  expect(at({ cmd: 'cat x-handoff.md', cwd: 'F:/x' })).toBe('f:/x/x-handoff.md')
  expect(at({ command: 'ls *handoff*.md $S/handoff.md' })).toBe('')
})

test('after /clear each session goes on with its own handoff, and only a chosen one', async ($, on) => {
  const s = session(on)
  const WINRI = 'D:\\Dev\\winri-lead\\winri-handoff.md'
  const STUDIO = 'D:\\Dev\\ai_studio\\ai-studio-handoff.md'
  const touch = (tool: string, file_path: string, more: object = {}) => $.tool.call({ tool, file_path, ...more } as never)
  const clear = async () => {
    s.calls.length = 0
    await $.session.end(end('clear'))
    await $.classic.SessionStart({ source: 'clear' } as never)
    await s.clock.advance(0)
    return s.calls.join('\n')
  }
  const command = async (args: string) => (await $.command.run({ command: 'token-guard', args } as never)).text

  await touch('Read', WINRI)
  expect(await clear()).toBe('') // not chosen yet
  expect(await command(`resume ${WINRI}`)).toMatch(/winri-handoff/)

  await touch('Read', WINRI)
  await touch('Read', STUDIO) // a look at the other project
  await touch('Edit', STUDIO, { agentId: 'a1' }) // an agent's work
  expect(await clear()).toMatch(/^Resume the handoff D:\\Dev\\winri-lead\\winri-handoff\.md:/)
  expect(await clear()).toMatch(/winri-handoff/) // cleared twice in a row

  await touch('Read', STUDIO) // the user turned to the other project, which is not chosen
  expect(await clear()).toBe('')
  await touch('Read', STUDIO)
  await command(`resume "${STUDIO}"`)
  expect(await clear()).toMatch(/ai-studio-handoff/)
  await touch('Edit', WINRI) // edits show what the session works on
  expect(await clear()).toMatch(/winri-handoff/)

  await $.classic.SessionStart({ source: 'compact' } as never)
  await s.clock.advance(0)
  expect(s.calls.length).toBe(1)
  await command('resume off')
  expect(await clear()).toBe('')
})

test('a session that was open before the plugin was loaded finds its handoff in the conversation', async ($, on) => {
  const s = session(on)
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', (_, e) => ({ value: { command: e.name } }) as never)
  const use = (tool: string, input: object) => ({ role: 'assistant', text: '', toolUses: [{ tool_use_id: 'x', tool, input }] })
  on('session.messages', () => ({
    value: [
      { role: 'user', text: 'go on', toolUses: [] },
      use('Bash', { command: 'cd /d/Dev/winri-lead && cat winri-handoff.md' }),
      use('Bash', { command: 'cat /d/Dev/other/other-handoff.md' }),
    ],
  }) as never)
  await $.command.run({ command: 'token-guard', args: 'resume D:/Dev/winri-lead/winri-handoff.md' } as never)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.session.end(end('clear'))
  await $.classic.SessionStart({ source: 'clear' } as never)
  await s.clock.advance(0)
  expect(s.calls.join()).toMatch(/^Resume the handoff D:\/Dev\/winri-lead\/winri-handoff\.md/)
})
