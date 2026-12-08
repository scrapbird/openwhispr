// Settings' view of a context plugin folder (see src/utils/contextPlugins.js).
export interface ContextPluginManifest {
  id: string;
  name: string;
  description: string;
  match: string[];
  command: string[];
  permissions: string[];
}

export interface ContextPluginEntry {
  id: string;
  plugin?: ContextPluginManifest;
  error?: { code: string; detail?: string };
  // The outcome of its last run in this session ("ok", "timeout", ...).
  lastOutcome?: string;
}
