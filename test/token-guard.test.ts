import { expect, mock, test } from 'claude-code/testing'

// Runs one session through a list of context sizes, one tool call each, and checks HUD and warnings.
test('HUD follows the context and each limit warns once', async ($, on) => {
  const clock = mock.clock(on)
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
  on('tool.call', () => ({ result: {} }))

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  expect(hud).toBe('🟢 0/320K')

  // [tokens, HUD, all warnings so far]
  const steps: [number | undefined, string, string][] = [
    [142_300, '🟢 142K/320K', ''],
    [199_999, '🟢 199K/320K', ''],
    [200_000, '🟡 200K/320K', '200K'],
    [250_000, '🟡 250K/320K', '200K'],
    [300_000, '🟠 300K/320K', '200K 300K'],
    [325_000, '🔴 325K/320K', '200K 300K 320K'],
    [undefined, '🟢 0/320K', '200K 300K 320K'], // after /compact or /clear
    [310_000, '🟠 310K/320K', '200K 300K 320K 300K'], // a jump shows only the highest level
  ]
  for (const [now, text, warned] of steps) {
    tokens = now
    await $.tool.call({ tool: 'Bash', command: 'ls' })
    await clock.advance(0)
    expect(hud).toBe(text)
    expect(warnings.join(' ')).toBe(warned)
    expect(told.length).toBe(warned.includes('320K') ? 1 : 0) // only the cap speaks to the session, once
  }
  expect(told[0]).toMatch(/already works with/)
  expect(told[0]).toMatch(/Only when there is none, create `<project>-handoff.md`/)
})

// Agents running at the cap are told once; the main loop and an agent started later are not.
test('running agents are told to save and stop', async ($, on) => {
  mock.clock(on)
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
  tokens = 320_000
  expect(await call()).toBe(1)
  expect(await call('a1')).toBe(2)
  expect(await call('a1')).toBe(1)
  expect(await call('a2')).toBe(2)
  expect(await call('later')).toBe(1)
})

// Opening a session that is already above the cap warns, but starts no turn; its first tool call tells it.
test('a resumed session above the cap is told at its first tool call', async ($, on) => {
  const clock = mock.clock(on)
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
