import { expect, mock, test } from 'claude-code/testing'

// Runs one session through a list of context sizes, one tool call each, and checks HUD and warnings.
test('HUD follows the context and each limit warns once', async ($, on) => {
  const clock = mock.clock(on)
  mock.store(on)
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
    file: { kind: 'file', size: 10, mtimeMs: Number.MAX_SAFE_INTEGER },
  }
  mock.store(on)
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
  await $.turn.complete(complete(SAVED_LINE, { agentId: 'a1' })) // an agent's answer counts for nothing
  await s.clock.advance(0)
  expect(s.calls.length).toBe(1)
  await $.turn.complete(complete(SAVED_LINE))
  await s.clock.advance(0)
  expect(s.calls[1]).toBe('/clear')
  expect(s.calls[2]).toMatch(/handoff file C:\\my work\\app-handoff\.md:/)
  await $.turn.complete(complete(SAVED_LINE)) // only once
  await s.clock.advance(0)
  expect(s.calls.length).toBe(3)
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
