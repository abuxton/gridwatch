import type { ClaudeSettingsInfo, SessionData, SessionSummary, SessionDetail, TransferContext } from './session';
import type { ClaudeSkillDef, SkillData, OrchestrationConfig, OrchestrationStatus } from './skill';
import type { ClaudeMcpServer, McpServerData } from './mcp';
import type { ClaudeAgentDef, CustomAgentData } from './agent';
import type { LspServerData } from './lsp';
import type { AllowedDirectory } from './dirs';
import type { AutoTagRule } from './autotag';

export interface PromptFeedback {
  prompt: string;
  score: number;
  feedback: string;
}

export interface InsightResult {
  overallScore: number;
  summary: string;
  promptFeedback: PromptFeedback[];
  suggestions: string[];
}

declare global {
  interface Window {
    gridwatchAPI: {
      getSessions: () => Promise<SessionData[]>;
      getSessionSummaries: () => Promise<SessionSummary[]>;
      getSessionDetail: (sessionId: string) => Promise<SessionDetail | null>;
      getLogTokens: () => Promise<{ date: string; tokens: number; utilisation: number; source: 'copilot' | 'claude' }[]>;
      renameSession: (sessionId: string, newSummary: string) => Promise<boolean>;
      archiveSession: (sessionId: string) => Promise<{ ok: boolean; error?: string }>;
      deleteSession: (sessionId: string) => Promise<{ ok: boolean; error?: string }>;
      setTags: (sessionId: string, tags: string[]) => Promise<boolean>;
      setNotes: (sessionId: string, notes: string) => Promise<boolean>;
      setPinned: (sessionId: string, pinned: boolean) => Promise<boolean>;
      getContext: (sessionId: string) => Promise<TransferContext>;
      writeTransfer: (sessionId: string, content: string) => Promise<string | null>;
      listTransfers: (sessionId: string) => Promise<{ name: string; date: string; size: number }[]>;
      readTransfer: (sessionId: string, filename: string) => Promise<string | null>;
      deleteTransfer: (sessionId: string, filename: string) => Promise<boolean>;
      setZoomFactor: (factor: number) => void;
      getZoomFactor: () => number;
      checkForUpdate: () => Promise<{ hasUpdate: boolean; latestVersion?: string; downloadUrl?: string }>;
      openExternal: (url: string) => Promise<void>;
      showInFolder: (filePath: string) => Promise<void>;
      openItemFolder: (type: 'session' | 'claude-session' | 'claude-meta' | 'skill' | 'mcp' | 'agent' | 'lsp' | 'dirs', name: string) => Promise<void>;
      saveToken: (token: string) => Promise<boolean>;
      hasToken: () => Promise<boolean>;
      getSources: () => Promise<{ copilot: boolean; claude: boolean }>;
      getAiSettings: () => Promise<{ provider: 'github' | 'anthropic'; hasAnthropicKey: boolean }>;
      setAiProvider: (provider: 'github' | 'anthropic') => Promise<{ ok: boolean; error?: string }>;
      saveAnthropicKey: (key: string) => Promise<boolean>;
      setSources: (sources: { copilot: boolean; claude: boolean }) => Promise<{ ok: boolean; error?: string }>;
      analyseSession: (messages: string[]) => Promise<InsightResult>;

      // Skills
      getSkills: () => Promise<SkillData[]>;
      getSkillFile: (skillName: string, fileName: string) => Promise<string | null>;
      saveSkillFile: (skillName: string, fileName: string, content: string) => Promise<boolean>;
      createSkill: (name: string, description: string) => Promise<{ ok: boolean; error?: string }>;
      deleteSkill: (skillName: string) => Promise<{ ok: boolean; error?: string }>;
      renameSkillFolder: (skillName: string, newName: string) => Promise<{ ok: boolean; error?: string }>;
      duplicateSkill: (skillName: string, newName: string) => Promise<{ ok: boolean; error?: string }>;
      toggleSkill: (skillName: string) => Promise<{ ok: boolean; error?: string }>;
      exportSkill: (skillName: string) => Promise<{ ok: boolean; filePath?: string; error?: string }>;
      importSkill: () => Promise<{ ok: boolean; name?: string; error?: string }>;
      setSkillTags: (skillName: string, tags: string[]) => Promise<boolean>;
      setSkillRelations: (skillName: string, childSkills: string[], linkedAgents: string[]) => Promise<boolean>;
      setSkillOrchestration: (skillName: string, config: OrchestrationConfig) => Promise<boolean>;
      previewOrchestrator: (skillName: string) => Promise<{ ok: boolean; block?: string; error?: string }>;
      generateOrchestrator: (skillName: string) => Promise<{ ok: boolean; status?: OrchestrationStatus; error?: string }>;
      pickDirectory: () => Promise<{ ok: boolean; path?: string; error?: string }>;
      getClaudeSettings: () => Promise<ClaudeSettingsInfo>;
      getClaudeAgents: () => Promise<ClaudeAgentDef[]>;
      getClaudeSkills: () => Promise<ClaudeSkillDef[]>;
      getClaudeMcpServers: () => Promise<ClaudeMcpServer[]>;
      getClaudeSkillFile: (id: string, rel: string) => Promise<string | null>;
      getClaudeAgentFile: (id: string) => Promise<string | null>;
      setClaudeDir: (dir: string | null) => Promise<{ ok: boolean; error?: string }>;
      clearClaudeMeta: () => Promise<{ ok: boolean; removed?: number; error?: string }>;
      installClaudeCli: () => Promise<{ ok: boolean; path?: string; error?: string }>;

      // MCP
      getMcpServers: () => Promise<McpServerData[]>;
      showMcpConfig: () => Promise<void>;
      toggleMcpServer: (serverName: string) => Promise<{ ok: boolean; enabled: boolean; error?: string }>;

      // LSP
      getLspServers: () => Promise<LspServerData[]>;
      toggleLspServer: (serverName: string) => Promise<{ ok: boolean; enabled: boolean; error?: string }>;

      // Agents
      getCustomAgents: () => Promise<CustomAgentData[]>;
      getAgentFile: (agentName: string, fileName: string) => Promise<string | null>;

      // Allowed Directories
      getAllowedDirs: () => Promise<AllowedDirectory[]>;
      addAllowedDir: () => Promise<{ ok: boolean; directory?: AllowedDirectory; error?: string }>;
      removeAllowedDir: (dirPath: string) => Promise<{ ok: boolean; error?: string }>;
      getAutoTagRules: () => Promise<AutoTagRule[]>;
      getKnownTags: () => Promise<string[]>;
      pickAutoTagDirectory: () => Promise<{ ok: boolean; path?: string; error?: string }>;
      addAutoTagRule: (dirPath: string, tags: string[]) => Promise<{ ok: boolean; rule?: AutoTagRule; error?: string }>;
      removeAutoTagRule: (id: string) => Promise<{ ok: boolean; error?: string }>;

      // Window controls
      getPlatform: () => Promise<string>;
      windowMinimize: () => Promise<void>;
      windowMaximize: () => Promise<void>;
      windowClose: () => Promise<void>;
    };
  }
  const __APP_VERSION__: string;
}

export {};
