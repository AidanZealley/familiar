// Everything @familiar-ai/core exports from its root: opening a workspace,
// the types in its signatures, and what hosts and plugins build with.
export {
  CapabilityError,
  openWorkspace,
  type CapabilitiesChange,
  type FamiliarCapabilities,
  type FamiliarChange,
  type FamiliarId,
  type FamiliarIdentity,
  type FamiliarSummary,
  type FamiliarsState,
  type ModelDefaults,
  type ModelDefaultsChange,
  type Decide,
  type DecisionAnswers,
  type DecisionData,
  type DecisionFor,
  type DecisionOption,
  type Workspace,
  type WorkspaceFamiliar,
  type WorkspaceOptions,
} from './workspace/index.ts'
export type {
  SessionEnd as FamiliarEnd,
  Wake,
  ModelRef,
  Storage,
} from '@earendil-works/pi-durable'
export type { ModelThinkingLevel } from '@earendil-works/pi-ai'
export type {
  LifetimeUsage,
  RequestKind,
  Spend,
  Tokens,
  Totals,
  UsageApi,
  UsageBin,
  UsagePage,
  UsageRequest,
  UsageSummary,
} from './usage/index.ts'
export type {
  ContextLimits,
  ContextPart,
  ContextUse,
} from './conversation/context.ts'
export type {
  AccountApi,
  AccountOptions,
  AccountState,
} from './account/index.ts'
export {
  JOB_KIND,
  MESSAGE_LIMITS,
  MessageError,
  type Author,
  type JobOutcome,
} from './conversation/message.ts'
export {
  FILE_LIMITS,
  FileError,
  type FileErrorCode,
  type FileId,
  type FileRef,
  type FilesApi,
  type FileStore,
} from './files/index.ts'
export {
  IMAGE_LIMITS,
  ImageError,
  type ImageErrorCode,
  type ImageId,
  type ImageRef,
  type ImagesApi,
  type ImagesOptions,
} from './images/index.ts'
export type { ImageProcessor } from '@earendil-works/pi-durable/tools'
export type { HistoryQuery, HistoryPage } from './rooms/index.ts'
export {
  ModelError,
  type ModelChoice,
  type ModelOption,
  type ModelSetting,
} from './conversation/models.ts'
export type { MemoryApi } from './memory/index.ts'
export {
  MAX_DEPTH,
  NOTICE_KIND,
  REPEATS_KIND,
  WATCHING_KIND,
  REPLY_KIND,
  RoomError,
  FORWARD_MESSAGE,
  type ForwardedDetails,
  type HandoffData,
  type JobData,
  type Mention,
  type NoteData,
  type ReplyData,
  type Room,
  type RoomApi,
  type RoomChange,
  type RoomId,
  type RoomMessage,
  type RoomMessageData,
  type RoomSetup,
  type RoomsApi,
  type RoomSummary,
  type RoomActivity,
  type TurnActivity,
  type NoticeAction,
  type RunOrigin,
  type NoticeData,
  type RepeatsData,
  type WatchingData,
  type RoomListing,
  type RoomPreview,
  type RoomsState,
  type RoomTurn,
} from './rooms/index.ts'
export {
  MAX_JOB_STEPS,
  type Job,
  type JobId,
  type JobListing,
  type RoomJobs,
} from './jobs/index.ts'
export { defaultPersona } from './persona.ts'
export {
  argsProblem,
  type ConnectionTool,
  type ToolRead,
  type ToolRun,
  type ToolRunsApi,
} from './tool-runs/index.ts'
export {
  LIVE_POLL,
  type LiveApi,
  type LiveOffer,
  type LiveRequest,
  type LiveSource,
  type LiveUpdate,
} from './live/index.ts'
export {
  DEFAULT_MAX_SCHEDULES,
  SCHEDULE_LIMITS,
  type SchedulesApi,
} from './schedules/index.ts'
export {
  MONITOR_LIMITS,
  MonitorError,
  PROACTIVITY,
  TAGS,
  MAX_PROACTIVE_CALLS,
  REPEAT_WITHIN_MS,
  WebhookError,
  type Condition,
  type AddedMonitor,
  type Monitor,
  type MonitorAction,
  type MonitorsApi,
  type MonitorState,
  type MonitorView,
  type NewMonitor,
  type Occurrence,
  type Proactivity,
  type RemovedMonitor,
  type SignalRef,
  type Tag,
  type Trigger,
  type LatestValue,
  type Received,
  type ResourceHealth,
  type Webhook,
  type WebhookMessage,
  type WebhookView,
  type WorkspaceMonitorsApi,
} from './monitors/index.ts'
export type { Notification, NotificationContext, Notify } from './notify.ts'
export { localMinute } from './time.ts'

export * as schema from '@earendil-works/pi-schema'

// Extending Familiar: tools, plugins, their connections and MCP servers.
export {
  defineTool,
  familiar,
  type ToolContext,
  type ToolResult,
  type ToolDetails,
  type ToolServices,
} from './tools.ts'
export {
  checkPlugins,
  definePlugin,
  type FamiliarPlugin,
  type FamiliarSecrets,
  type FamiliarTool,
  type PluginClose,
  type PluginContext,
  type PluginEnv,
  upgradeWebSocket,
} from './plugins/index.ts'
export {
  ConnectionError,
  memorySecrets,
  secretValue,
  type Connection,
  type ConnectionInfo,
  type ConnectionsApi,
  type PluginFetch,
  type PluginSecret,
  type SecretStore,
  type ToolAnnotations,
  type ToolSettings,
  type ToolInfo,
} from './connections/index.ts'
export {
  QuestionError,
  QuestionGone,
  type Answer,
  type Form,
  type FormField,
  type Question,
} from './questions/index.ts'
export {
  AUTO_CODE_TOKENS,
  McpConfigError,
  type McpApi,
  type McpConnectionInfo,
  type McpMode,
  type McpServer,
  type McpStdioFactory,
  type McpStdioTransport,
} from './mcp/servers.ts'
