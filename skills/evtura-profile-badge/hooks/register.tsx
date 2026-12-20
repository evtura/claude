import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Active, CallProfiles, Choice, ProfileColors } from '../types'

const EVTURA = /^mcp__evtura__/
const SWITCH_TOOL = 'mcp__evtura__switch_profile'
const RELOAD_TOOL = 'mcp__evtura__reload_config'

// Change a tag when that value's stored shape changes: it declines what an
// older version stored, which outlives a reload.
const active = atom({ plugin: 'evtura-profile-badge', key: 'active' } as const, null, {
  shape: 'active-2',
})
const calls = atom({ plugin: 'evtura-profile-badge', key: 'calls' } as const, {}, {
  shape: 'calls-2',
})
const colors = atom({ plugin: 'evtura-profile-badge', key: 'colors' } as const, {}, {
  shape: 'colors-1',
})

/** The shim's switch_profile description: `Currently active: "<name>".` */
const ACTIVE_IN_DESCRIPTION = /Currently active: "([^"]+)"/
/**
 * The shim's answers naming the active profile: switch_profile's
 * `Switched to profile "<name>" (...)` or `Already using profile "<name>".`,
 * and reload_config's `Active profile: "<name>".`
 */
const ACTIVE_IN_RESULT = /(?:Switched to profile|Already using profile|Active profile:) "([^"]+)"/
/** After the active profile's name, wherever the shim reports it: `Color: "#hex".` */
const COLOR = /Color: "(#[0-9a-fA-F]{3}(?:[0-9a-fA-F]{3})?)"/
/**
 * Wherever the shim says no profile is selected (switch_profile's
 * description, a refused call, a reload that dropped the active profile),
 * followed by `Choose a profile: "Amber" (#d9534f), "Sam".`
 */
const NO_PROFILE = /No profile selected/
const CHOICES = /Choose a profile: ((?:"[^"]+"(?: \(#[0-9a-fA-F]{3,6}\))?(?:, )?)+)\./
const CHOICE = /"([^"]+)"(?: \((#[0-9a-fA-F]{3}(?:[0-9a-fA-F]{3})?)\))?/g

/** The profiles a no-profile text offers, in the shim's order. */
function parseChoices(text: string): Choice[] {
  const list = text.match(CHOICES)?.[1] ?? ''
  return [...list.matchAll(CHOICE)].map(([, name = '', color]) => (color === undefined ? { name } : { name, color }))
}

/** What a shim text says is active, with its colour from the config file, or that none is. */
function parseActive(text: string | undefined, pattern: RegExp): Active | null {
  if (text === undefined) return null
  if (NO_PROFILE.test(text)) return { choices: parseChoices(text) }
  const name = text.match(pattern)?.[1]
  return name === undefined ? null : { name }
}

/** The colour a text reports for its active profile. */
function reportedColor(text: string | undefined) {
  return text?.match(COLOR)?.[1]
}

/** The profile's "color" from the shim's config file, or Amber in the warning colour and others in another. */
function background(profile: string, known: ProfileColors) {
  return known[profile] ?? (profile === 'Amber' ? 'warning' : 'suggestion')
}

/** Black or white, whichever reads better on the background. */
function foreground(bg: string) {
  const hex = bg.match(/^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/)?.[1]
  if (hex === undefined) return 'inverseText'
  const full = hex.length === 3 ? [...hex].map(c => c + c).join('') : hex
  const channel = (i: number) => parseInt(full.slice(i, i + 2), 16) / 255
  const luminance = 0.2126 * channel(0) + 0.7152 * channel(2) + 0.0722 * channel(4)
  return luminance > 0.55 ? '#000000' : '#ffffff'
}

/** The background of the "Choose a profile" chip and of a call made with no profile. */
const NONE_BG = 'permission'

/** The profile the shim's "Use Evtura as ..." example names: the first that isn't Amber. */
function exampleName(choices: Choice[]) {
  return (choices.find(c => c.name !== 'Amber') ?? choices[0])?.name
}

/**
 * Records what the shim reported: the active profile and its colour, that
 * none is selected and the profiles on offer, or (null) that it isn't known.
 */
async function setActive($: EngineInterface, reported: Active | null, color?: string) {
  await update($, active, () => reported)
  if (reported === null) return
  const reportedColors: Choice[] = 'choices' in reported ? reported.choices : [{ name: reported.name, color }]
  await update($, colors, (all: ProfileColors) => {
    const next = { ...all }
    for (const c of reportedColors) {
      if (c.color === undefined) delete next[c.name]
      else next[c.name] = c.color
    }
    return next
  })
}

type Found = { state: Active; color: string | undefined }

/** Reads the active profile from the shim's switch_profile tool description. */
async function discover($: EngineInterface): Promise<Found | null> {
  return fromTools(await $.tool.list())
}

/** What a tool list says of the shim: its switch_profile description, or null with no Evtura tools. */
function fromTools(tools: readonly { name: string; description?: string }[]): Found | null {
  const sw = tools.find(t => t.name === SWITCH_TOOL)
  const found = parseActive(sw?.description, ACTIVE_IN_DESCRIPTION)
  if (found) return { state: found, color: reportedColor(sw?.description) }
  // Evtura tools with no switch_profile: the shim has only one profile.
  return tools.some(t => EVTURA.test(t.name)) ? { state: { name: '(single profile)' }, color: undefined } : null
}

/** Asks the shim again while its state isn't known, and records what it says. */
async function refresh($: EngineInterface): Promise<Active | null> {
  const known = await read($, active)
  if (known !== null) return known
  const found = await discover($)
  if (found === null) return null
  await setActive($, found.state, found.color)
  return found.state
}

/** The active profile's name, null when none is selected, or 'unknown'. */
async function current($: EngineInterface): Promise<string | null> {
  let known = await read($, active)
  if (known === null) {
    const found = await discover($)
    if (found === null) return 'unknown'
    await setActive($, found.state, found.color)
    known = found.state
  }
  return 'choices' in known ? null : known.name
}

function remember($: EngineInterface, id: string, profile: string | null) {
  return update($, calls, (all: CallProfiles) => {
    const entries = Object.entries(all)
    const kept: CallProfiles = entries.length >= 500 ? Object.fromEntries(entries.slice(-400)) : all
    return { ...kept, [id]: profile }
  })
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const result = await next(e)
    // Clears the status line an earlier version pinned; the band above the
    // prompt shows the profile instead.
    $.ui.status(undefined)
    // A restart or resume also restarts the shim, which goes back to its
    // starting state (no profile, unless the config file names a
    // defaultProfile), so a profile saved earlier can't be trusted. Ask the
    // shim again; if its tools aren't connected yet, the tool.list hook below
    // reads them when they join.
    await setActive($, null)
    const found = await discover($).catch(() => null)
    if (found !== null) await setActive($, found.state, found.color)
    return result
  })

  // The engine raises tool.list again whenever the names of the session's
  // tools change: when the evtura server connects after session.start, and
  // when a switch or reload adds or drops Evtura's own tools. With no profile
  // no Evtura tool is ever called, so this is how the band learns to show
  // "Choose a profile" before the first message.
  on('tool.list', async ($, e, next) => {
    const listed = await next(e)
    if (listed.value !== undefined) {
      const found = fromTools(listed.value)
      // No Evtura tools at all: the server is gone, and the band with it.
      await setActive($, found?.state ?? null, found?.color)
    }
    return listed
  }).catch(($, e, next) => next(e)) // A badge failure never changes the tool list.

  // A fallback for tool.list: if the shim's state still isn't known when the
  // person sends a message, ask again, so the band is up while Claude answers.
  on('prompt.submit', async ($, e, next) => {
    await refresh($).catch(() => null)
    return next(e)
  }).catch(($, e, next) => next(e)) // Never holds up a message.

  // Hook only events every Claude Code in use knows: the engine refuses the
  // whole module over one it doesn't (the desktop app's 2.1.331 has no
  // ui.tip, and with that hook the badge drew nothing there).

  // The band directly above the prompt: the desktop app draws a mod's own row
  // here, highlighted and with no mod name. (It draws none in the footer under
  // the prompt: the SessionMode and PromptHint spots were tried and ignored.)
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const state = await read($, active)
    if (state === null || e.props.hasSurvey) return next(e)

    const known = await read($, colors)
    const { Box, Text } = $.ui.resolve(e)

    if ('choices' in state) {
      const example = exampleName(state.choices)
      return (
        <Box flexDirection="row" flexWrap="wrap" columnGap={1}>
          <Box backgroundColor={NONE_BG} paddingX={1}>
            <Text color="inverseText" weight="bold">
              Evtura: Choose a profile
            </Text>
          </Box>
          {example === undefined ? (
            <Text dimColor>no profiles in the config file</Text>
          ) : (
            <Text dimColor>Tip: say "Use Evtura as {example}" to pick one of</Text>
          )}
          {state.choices.map(c => {
            const bg = background(c.name, known)
            return (
              <Box key={c.name} backgroundColor={bg} paddingX={1}>
                <Text color={foreground(bg)}>{c.name}</Text>
              </Box>
            )
          })}
        </Box>
      )
    }

    const bg = background(state.name, known)
    return (
      <Box flexDirection="row">
        <Box backgroundColor={bg} paddingX={1}>
          <Text color={foreground(bg)} weight="bold">
            Evtura profile: {state.name}
          </Text>
        </Box>
      </Box>
    )
  })

  on('ui.render', { component: 'BesidePrompt' }, async ($, e, next) => {
    const state = await read($, active)
    if (state === null) return next(e)

    const none = 'choices' in state
    const long = none ? 'Evtura: Choose a profile' : `Evtura profile: ${state.name}`
    const short = none ? 'Choose a profile' : state.name
    const text = long.length + 2 <= e.props.maxColumns ? long : short
    if (text.length + 2 > e.props.maxColumns) return next(e)

    const bg = none ? NONE_BG : background(state.name, await read($, colors))
    const { Box, Text } = $.ui.resolve(e)
    return (
      <Box backgroundColor={bg} paddingX={1}>
        <Text color={none ? 'inverseText' : foreground(bg)} weight="bold">
          {text}
        </Text>
      </Box>
    )
  })

  on('tool.call', { tool: EVTURA }, async ($, e, next) => {
    if (e.tool !== SWITCH_TOOL && e.tool !== RELOAD_TOOL) {
      // The profile the request goes out under is the one active as it starts.
      await remember($, e.tool_use_id, await current($))
      const ran = await next(e)
      // The shim refused it for want of a profile: the badge says so too.
      const refused = parseActive(ran.text, ACTIVE_IN_RESULT)
      if (refused !== null && 'choices' in refused) {
        await setActive($, refused)
        await remember($, e.tool_use_id, null)
      }
      return ran
    }

    const ran = await next(e)
    // A failed switch or reload names no active profile and changes nothing,
    // unless it says none is selected.
    const reported = parseActive(ran.text, ACTIVE_IN_RESULT)
    if (reported) await setActive($, reported, reportedColor(ran.text))
    const now = reported === null ? await current($) : 'choices' in reported ? null : reported.name
    await remember($, e.tool_use_id, now)
    return ran
  }).catch(($, e, next) => next(e)) // A badge failure never blocks the Evtura call.

  on('ui.render', { component: 'ToolUse', props: { tool: EVTURA } }, async ($, e, next) => {
    const row = await next(e)
    const all = await read($, calls)
    const profile = all[e.props.tool_use_id]
    if (profile === undefined) return row

    const bg = profile === null ? NONE_BG : background(profile, await read($, colors))
    const { Box, Text } = $.ui.resolve(e)
    const isSwitch = e.props.tool === SWITCH_TOOL
    const label = isSwitch ? 'Evtura profile now' : 'Evtura profile'

    return (
      <Box flexDirection="column">
        {row}
        <Box flexDirection="row">
          <Text dimColor>  ⎿ </Text>
          <Box backgroundColor={bg} paddingX={1}>
            <Text color={profile === null ? 'inverseText' : foreground(bg)} weight="bold">
              {label}: {profile ?? 'none selected'}
            </Text>
          </Box>
        </Box>
      </Box>
    )
  })
}
