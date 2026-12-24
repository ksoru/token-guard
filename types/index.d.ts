declare module 'claude-code' {
  interface PluginState {
    // The handoff this session works with; kept here because /reload-plugins empties the module's own variables.
    // secondsLeft: until the automatic /clear; null = no countdown is running.
    'token-guard': { lead: string; secondsLeft: number | null }
  }
}
