export interface McpEnvVar {
  name: string
  isSecret: boolean
}

export interface McpTool {
  name: string
  description?: string
  inputSchema?: Record<string, unknown>
}

export interface McpServerData {
  name: string
  type: 'local' | 'remote'
  command?: string
  args?: string[]
  url?: string
  envVars: McpEnvVar[]
  toolCount?: number
  tools: McpTool[]
  connectionTime?: number
  enabled: boolean
}

/** A Claude Code MCP server definition. Read-only; GridWatch never starts these servers. */
export interface ClaudeMcpServer {
  id: string
  name: string
  /** user = ~/.claude.json mcpServers, local = ~/.claude.json projects[path], project = <root>/.mcp.json, plugin = <plugin>/.mcp.json */
  scope: 'user' | 'local' | 'project' | 'plugin'
  projectRoot?: string
  pluginName?: string
  type: 'stdio' | 'http' | 'sse'
  command?: string
  /** Secret-looking values replaced with •••• */
  args: string[]
  /** User info removed and query values replaced with •••• */
  url?: string
  /** Names only; values never leave the main process. */
  envVars: McpEnvVar[]
  headerNames: string[]
}
