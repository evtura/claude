import { expect, test } from 'claude-code/testing'

const SWITCH_DESC =
  'Switch the Evtura MCP connection to a different configured environment. Currently active: "Amber". Available: Amber, Izzy.'

type Drawn = { findAll(q: { type: string }): Promise<{ props: Record<string, unknown> }[]> }

/** The background colours of the Boxes a drawing holds. */
async function backgrounds(ui: Drawn) {
  return (await ui.findAll({ type: 'Box' })).map(box => box.props.backgroundColor).filter(Boolean)
}

function row(id: string, tool: string) {
  return {
    plugin: 'evtura-profile-badge',
    component: 'ToolUse',
    requestId: id,
    surface: 'terminal',
    props: { tool_use_id: id, tool, input: {}, isRunning: false, isErrored: false, isInterrupted: false },
  } as const
}

test('each Evtura call shows the profile it ran under, across a switch', async ($, on) => {
  on('tool.list', () => ({ value: [
    { name: 'mcp__evtura__workspace', description: 'Manage workspaces', mcp: true },
    { name: 'mcp__evtura__switch_profile', description: SWITCH_DESC, mcp: true },
  ] }))
  on('ui.status', () => ({ value: undefined }))
  on('tool.call', (_, e) =>
    e.tool === 'mcp__evtura__switch_profile'
      ? { result: {}, text: 'Switched to profile "Izzy" (https://x).' }
      : { result: {}, text: 'ok' },
  )

  await $.tool.call({ tool: 'mcp__evtura__workspace', tool_use_id: 'a', operation: 'list' } as never)
  await $.tool.call({ tool: 'mcp__evtura__switch_profile', tool_use_id: 'b', profile: 'Izzy' } as never)
  await $.tool.call({ tool: 'mcp__evtura__workspace', tool_use_id: 'c', operation: 'list' } as never)

  const expected: Record<string, RegExp> = {
    a: /Evtura profile: Amber/,
    b: /Evtura profile now: Izzy/,
    c: /Evtura profile: Izzy/,
  }
  for (const [id, text] of Object.entries(expected)) {
    const ui = await $.ui.mount(row(id, id === 'b' ? 'mcp__evtura__switch_profile' : 'mcp__evtura__workspace'))
    const line = await ui.find({ type: 'Text', text })
    expect(line).toBeDefined()
    await ui.unmount()
  }

  const chip = await $.ui.mount({
    plugin: 'evtura-profile-badge',
    component: 'BesidePrompt',
    surface: 'desktop',
    props: { maxColumns: 40, floatRows: 0, floatColumns: 40 },
  } as never)
  expect(await chip.find({ type: 'Text', text: 'Evtura profile: Izzy' })).toBeDefined()
  await chip.unmount()

  const footer = await $.ui.mount({
    plugin: 'evtura-profile-badge',
    component: 'AbovePrompt',
    surface: 'desktop',
    props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 10 },
  } as never)
  expect(await footer.find({ type: 'Text', text: 'Evtura profile: Izzy' })).toBeDefined()
  await footer.unmount()
})

test('session start drops a saved profile and asks the shim again', async ($, on) => {
  // The shim's description says Amber, as it does after a restart.
  on('tool.list', () => ({ value: [{ name: 'mcp__evtura__switch_profile', description: SWITCH_DESC, mcp: true }] }))
  on('ui.status', () => ({ value: undefined }))
  on('tool.call', () => ({ result: {}, text: 'Switched to profile "Sam" (https://x).' }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))

  // Saved before the restart: Sam.
  await $.tool.call({ tool: 'mcp__evtura__switch_profile', tool_use_id: 's', profile: 'Sam' } as never)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const footer = await $.ui.mount({
    plugin: 'evtura-profile-badge',
    component: 'AbovePrompt',
    surface: 'desktop',
    props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 10 },
  } as never)
  expect(await footer.find({ type: 'Text', text: 'Evtura profile: Amber' })).toBeDefined()
  await footer.unmount()
})

test('a failed switch keeps the old profile', async ($, on) => {
  on('tool.list', () => ({ value: [{ name: 'mcp__evtura__switch_profile', description: SWITCH_DESC, mcp: true }] }))
  on('ui.status', () => ({ value: undefined }))
  on('tool.call', () => ({ result: {}, text: 'Failed to switch to "Izzy": boom', isError: true }))

  await $.tool.call({ tool: 'mcp__evtura__switch_profile', tool_use_id: 'f', profile: 'Izzy' } as never)

  const ui = await $.ui.mount(row('f', 'mcp__evtura__switch_profile'))
  expect(await ui.find({ type: 'Text', text: /Evtura profile now: Amber/ })).toBeDefined()
  await ui.unmount()
})

test('a colour the shim reports colours the band and the call line', async ($, on) => {
  on('tool.list', () => ({ value: [{ name: 'mcp__evtura__switch_profile', description: SWITCH_DESC, mcp: true }] }))
  on('ui.status', () => ({ value: undefined }))
  on('tool.call', (_, e) =>
    (e as { profile?: string }).profile === 'Izzy'
      ? { result: {}, text: 'Switched to profile "Izzy" (https://x). Color: "#f5d90a".' }
      : { result: {}, text: 'Switched to profile "Amber" (https://x).' },
  )

  await $.tool.call({ tool: 'mcp__evtura__switch_profile', tool_use_id: 'j', profile: 'Izzy' } as never)

  const band = await $.ui.mount({
    plugin: 'evtura-profile-badge',
    component: 'AbovePrompt',
    surface: 'desktop',
    props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 10 },
  } as never)
  const text = await band.find({ type: 'Text', text: 'Evtura profile: Izzy' })
  // A light yellow takes dark text.
  expect(text?.props.color).toBe('#000000')
  expect(await backgrounds(band)).toEqual(['#f5d90a'])
  await band.unmount()

  const line = await $.ui.mount(row('j', 'mcp__evtura__switch_profile'))
  expect(await backgrounds(line)).toEqual(['#f5d90a'])
  await line.unmount()

  // Amber has no colour in the config: back to the warning colour.
  await $.tool.call({ tool: 'mcp__evtura__switch_profile', tool_use_id: 'k', profile: 'Amber' } as never)
  const after = await $.ui.mount(row('k', 'mcp__evtura__switch_profile'))
  expect(await backgrounds(after)).toEqual(['warning'])
  await after.unmount()
})

const NONE_DESC =
  'Switch the Evtura MCP connection to a different configured environment. No profile selected — Evtura tools refuse until one is chosen. Choose a profile: "Amber" (#d97757), "Sam", "Izzy" (#f5d90a). To pick one, call switch_profile with its name, e.g. when the user says "Use Evtura as Sam".'

function band() {
  return {
    plugin: 'evtura-profile-badge',
    component: 'AbovePrompt',
    surface: 'desktop',
    props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 10 },
  } as never
}

test('with no profile the band says "Choose a profile", how, and the profiles in their colours', async ($, on) => {
  on('tool.list', () => ({ value: [{ name: 'mcp__evtura__switch_profile', description: NONE_DESC, mcp: true }] }))
  on('ui.status', () => ({ value: undefined }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount(band())
  expect(await ui.find({ type: 'Text', text: 'Evtura: Choose a profile' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /say "Use Evtura as Sam"/ })).toBeDefined()
  for (const name of ['Amber', 'Sam', 'Izzy']) {
    expect(await ui.find({ type: 'Text', text: name })).toBeDefined()
  }
  expect(await ui.find({ type: 'Text', text: /Evtura profile:/ })).toBeUndefined()
  expect(await backgrounds(ui)).toEqual(['permission', '#d97757', 'suggestion', '#f5d90a'])
  await ui.unmount()

  const chip = await $.ui.mount({
    plugin: 'evtura-profile-badge',
    component: 'BesidePrompt',
    surface: 'desktop',
    props: { maxColumns: 40, floatRows: 0, floatColumns: 40 },
  } as never)
  expect(await chip.find({ type: 'Text', text: 'Evtura: Choose a profile' })).toBeDefined()
  await chip.unmount()
})

test('a call refused for want of a profile says none, and a switch then shows the profile', async ($, on) => {
  on('tool.list', () => ({ value: [{ name: 'mcp__evtura__switch_profile', description: NONE_DESC, mcp: true }] }))
  on('ui.status', () => ({ value: undefined }))
  on('tool.call', (_, e) =>
    e.tool === 'mcp__evtura__switch_profile'
      ? { result: {}, text: 'Switched to profile "Izzy" (https://x). Color: "#f5d90a".' }
      : {
          result: {},
          isError: true,
          text: '"workspace" did not run. No profile selected — Evtura tools refuse until one is chosen. Choose a profile: "Amber" (#d97757), "Izzy" (#f5d90a).',
        },
  )

  await $.tool.call({ tool: 'mcp__evtura__workspace', tool_use_id: 'r', operation: 'list' } as never)
  const refused = await $.ui.mount(row('r', 'mcp__evtura__workspace'))
  expect(await refused.find({ type: 'Text', text: /Evtura profile: none selected/ })).toBeDefined()
  await refused.unmount()

  await $.tool.call({ tool: 'mcp__evtura__switch_profile', tool_use_id: 's', profile: 'Izzy' } as never)
  const ui = await $.ui.mount(band())
  expect(await ui.find({ type: 'Text', text: 'Evtura profile: Izzy' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Choose a profile/ })).toBeUndefined()
  expect(await backgrounds(ui)).toEqual(['#f5d90a'])
  await ui.unmount()
})

test('a reload that removes the active profile goes back to "Choose a profile"', async ($, on) => {
  on('tool.list', () => ({ value: [{ name: 'mcp__evtura__switch_profile', description: SWITCH_DESC, mcp: true }] }))
  on('ui.status', () => ({ value: undefined }))
  on('tool.call', () => ({
    result: {},
    text: 'Reloaded /x.json (removed: Amber). The active profile "Amber" was removed from the file, so the shim disconnected. No profile selected — Evtura tools refuse until one is chosen. Choose a profile: "Izzy". To pick one, call switch_profile with its name, e.g. when the user says "Use Evtura as Izzy".',
  }))

  await $.tool.call({ tool: 'mcp__evtura__reload_config', tool_use_id: 'l' } as never)
  const ui = await $.ui.mount(band())
  expect(await ui.find({ type: 'Text', text: 'Evtura: Choose a profile' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /say "Use Evtura as Izzy"/ })).toBeDefined()
  await ui.unmount()

  const line = await $.ui.mount(row('l', 'mcp__evtura__reload_config'))
  expect(await line.find({ type: 'Text', text: /Evtura profile: none selected/ })).toBeDefined()
  await line.unmount()
})

test('the band shows "Choose a profile" once the shim connects after session start, with no Evtura call', async ($, on) => {
  // At session start the evtura server hasn't connected: no Evtura tools.
  let tools: { name: string; description: string; mcp: boolean }[] = [{ name: 'Bash', description: 'Run a command', mcp: false }]
  on('tool.list', () => ({ value: tools }))
  on('ui.status', () => ({ value: undefined }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('prompt.submit', (_, e) => ({ text: e.text }))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const before = await $.ui.mount(band())
  expect(await before.find({ type: 'Text', text: /Evtura/ })).toBeUndefined()
  await before.unmount()

  // The shim's tools join; the person sends a first message that calls no Evtura tool.
  tools = [...tools, { name: 'mcp__evtura__switch_profile', description: NONE_DESC, mcp: true }]
  expect(await $.prompt.submit({ text: 'hello' } as never)).toEqual({ text: 'hello' })

  const ui = await $.ui.mount(band())
  expect(await ui.find({ type: 'Text', text: 'Evtura: Choose a profile' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Tip: say "Use Evtura as Sam" to pick one of/ })).toBeDefined()
  await ui.unmount()
})
