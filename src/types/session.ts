export interface TokenDataPoint {
  timestamp: string;
  tokens: number;
  utilisation: number;
}

export interface CompactionEvent {
  timestamp: string;
  triggerUtilisation: number;
  forced: boolean;
  messagesReplaced?: number;
  newMessages?: number;
  tokensSaved?: number;
  summary?: string;
  checkpointContent?: string;
}

export interface RewindSnapshot {
  snapshotId: string;
  userMessage: string;
  timestamp: string;
  gitBranch?: string;
  fileCount: number;
}

export interface UserMessage {
  content: string;
  model?: string;
  timestamp?: string;
}

export interface ContextCostItem {
  label: string;
  path?: string;
  tokens: number;
}

export interface ContextCost {
  items: ContextCostItem[];
  totalTokens: number;
}

/** Token usage (and cost, when Claude Code recorded it) for one model within a session. */
export interface ModelUsage {
  model: string;
  costUSD?: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
}

/** Usage and cost of a Claude Code session. Token sums cover the main thread's API requests. */
export interface SessionCost {
  /** From Claude Code's own cost tracking; undefined if the transcript has none. */
  totalCostUSD?: number;
  apiDurationMs?: number;
  linesAdded?: number;
  linesRemoved?: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  /** Sorted by cost, then output tokens, descending. */
  byModel: ModelUsage[];
}

/** One subagent run inside a Claude Code session. */
export interface SubagentUsage {
  agentId: string;
  type: string;
  description?: string;
  model?: string;
  peakTokens: number;
  outputTokens: number;
  toolCalls: number;
  costUSD?: number;
}

/** What Settings → Claude Code shows. */
export interface ClaudeSettingsInfo {
  dir: string;
  dirSource: 'setting' | 'env' | 'default';
  dirExists: boolean;
  sessionCount: number;
  version?: string;
  settingsFound: boolean;
  model?: string;
  permissionMode?: string;
  additionalDirectories: { path: string; exists: boolean }[];
  /** Where GridWatch keeps Claude session tags, notes, pins and titles. */
  metaDir: string;
  /** Number of Claude sessions with GridWatch metadata. */
  metaCount: number;
}

/** What the Transfer page can carry from a source session into a target session. */
export interface TransferContext {
  plan: string | null;
  checkpoints: string[];
  notes: string;
  tags: string[];
  /** Recent user prompts; filled for Claude sources only. */
  prompts: string[];
}

/** Which CLI produced the session. Claude Code sessions are read-only in GridWatch. */
export type SessionSource = 'copilot' | 'claude';

/** Lightweight session info for list views and cards — no expensive nested arrays. */
export interface SessionSummary {
  id: string;
  source: SessionSource;
  /** Claude only: started from the Claude desktop app, by a project thread or directly in the Code tab. */
  desktop?: 'project' | 'chat';
  cwd: string;
  gitRoot?: string;
  repository?: string;
  branch?: string;
  summary?: string;
  summaryCount: number;
  createdAt: string;
  updatedAt: string;
  turnCount: number;
  toolsUsed: string[];
  copilotVersion?: string;
  claudeVersion?: string;
  lastUserMessage?: string;
  tags: string[];
  autoTags: string[];
  notes: string;
  /** True when the user has pinned this session to the top of the list. */
  pinned: boolean;
  peakTokens: number;
  peakUtilisation: number;
  /** Context-window size (denominator) seen on the peak utilisation log line, if known. */
  contextWindow?: number;
  /** Claude sessions only. */
  cost?: SessionCost;
  /** True when the context window was inferred rather than known for the model (Claude only). */
  contextWindowEstimated?: boolean;
  /** First recorded token count / utilisation for the session ("Initial"), if known. */
  initialTokens?: number;
  initialUtilisation?: number;
  /** True when this session's process log was pruned by Copilot (so token data is unavailable). */
  tokenLogPruned: boolean;
  /** True when token stats came from a persisted gridwatch.json snapshot, not a live log. */
  tokenStatsCached?: boolean;
  isResearch: boolean;
  isReview: boolean;
  agentTypes: string[];
  userMessageCount: number;
  researchReportCount: number;
}

/** Expensive detail fields loaded on demand for a single session. */
export interface SessionDetail {
  userMessages: UserMessage[];
  tokenHistory: TokenDataPoint[];
  compactions: CompactionEvent[];
  rewindSnapshots: RewindSnapshot[];
  filesModified: string[];
  researchReports: string[];
  contextCost?: ContextCost;
  /** Claude sessions only; loaded with the detail, not the list. */
  subagents?: SubagentUsage[];
}

/** Full session data — summary + detail combined. */
export interface SessionData extends SessionSummary, SessionDetail {}
