export interface CustomAgentData {
  name: string;
  displayName: string;
  description: string;
  files: { name: string; size: number; modifiedAt: string }[];
  createdAt: string;
  modifiedAt: string;
}

/** A Claude Code agent definition (user, project or plugin). Read-only in GridWatch. */
export interface ClaudeAgentDef {
  /** Opaque id; the main process maps it to the file, so the renderer never sends a path. */
  id: string;
  name: string;
  description: string;
  scope: 'user' | 'project' | 'plugin';
  pluginName?: string;
  projectRoot?: string;
  fileName: string;
  size: number;
  modifiedAt: string;
}
