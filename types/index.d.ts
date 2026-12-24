declare module 'claude-code' {
  interface PluginState {
    // The handoff this session works with; kept here because /reload-plugins empties the module's own variables.
    'token-guard': { lead: string }
  }
}
