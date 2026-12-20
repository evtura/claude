/** A profile the shim offers while none is selected, with its "color" from the config file. */
export type Choice = { name: string; color?: string }

/** What the shim last reported: the active profile's name, or that none is selected and the profiles to choose from. */
export type Active = { name: string } | { choices: Choice[] }

/** Per tool_use_id, the profile the call ran under when it started, or null when no profile was selected. */
export type CallProfiles = Record<string, string | null>

/** Profile name to its "color" from the shim's config file, as the shim last reported it. */
export type ProfileColors = Record<string, string>

declare module 'claude-code' {
  interface PluginState {
    'evtura-profile-badge': {
      /** The shim's active profile, or null until it is known. */
      active: Shaped<Active | null>
      calls: Shaped<CallProfiles>
      colors: Shaped<ProfileColors>
    }
  }
}
