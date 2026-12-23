import type { Op } from '@earendil-works/chord/delta'
import type { AgentState, ConversationView } from '@earendil-works/pi-durable'
import type { AccountState } from '../account/index.ts'
import type { LiveUpdate } from '../live/index.ts'
import type { MemoryState } from '../memory/index.ts'
import type { Author } from '../conversation/message.ts'
import type { RoomActivity, RoomsState } from '../rooms/index.ts'
import type { RoomJobs } from '../jobs/index.ts'
import type { SchedulesState } from '../schedules/index.ts'
import type { MonitorsState } from '../monitors/index.ts'
import type { FamiliarsState } from '../workspace/index.ts'

// The wire contract every client speaks. Owned here; @familiar-ai/client imports
// these types, so a change to the API is a type error on both sides. Routes
// are typed by `HttpApi`; the event stream, which Hono's client can't type,
// by `StreamEvent`. A room's log is Pi's view as it is, so clients type it
// with Pi's own types.
export type {
  Author,
  ForwardedBy,
  HANDOFF_KIND,
  JOB_KIND,
  JobOutcome,
  MESSAGE_KIND,
  NOTE_KIND,
  SCHEDULED_KIND,
} from '../conversation/message.ts'
export type {
  FILE_LIMITS,
  FileErrorCode,
  FileId,
  FileRef,
} from '../files/types.ts'
export type {
  IMAGE_LIMITS,
  ImageErrorCode,
  ImageId,
  ImageRef,
} from '../images/types.ts'
export type { HistoryQuery, HistoryPage } from '../rooms/index.ts'
export type { Job, JobListing, RoomJobs } from '../jobs/index.ts'
export type { LiveSource, LiveUpdate } from '../live/index.ts'
export type { ToolRead, ToolRun } from '../tool-runs/index.ts'
export type {
  FORWARD_MESSAGE,
  ForwardedDetails,
  HandoffData,
  JobData,
  Mention,
  NOTICE_KIND,
  NoticeAction,
  RunOrigin,
  NoticeData,
  REPEATS_KIND,
  RepeatsData,
  WATCHING_KIND,
  WatchingData,
  TOOL_RUN_KIND,
  ToolRunData,
  NoteData,
  REPLY_KIND,
  ReplyData,
  Room,
  RoomActivity,
  RoomId,
  RoomListing,
  RoomMessageData,
  RoomPreview,
  RoomScheduledData,
  RoomsState,
  RoomSummary,
  RoomTurn,
  TurnActivity,
} from '../rooms/index.ts'
export type {
  CapabilitiesChange,
  FamiliarCapabilities,
  FamiliarId,
  FamiliarIdentity,
  FamiliarsState,
  FamiliarSummary,
  ModelDefaults,
  ModelDefaultsChange,
  DecisionOption,
} from '../workspace/index.ts'
export type { ModelOption, ModelSetting } from '../conversation/models.ts'
export type { AgentState } from '@earendil-works/pi-durable'
export type { AccountState } from '../account/index.ts'
export type { Schedule, SchedulesState } from '../schedules/index.ts'
export type {
  Condition,
  Monitor,
  MonitorAction,
  MonitorsState,
  MonitorState,
  MonitorView,
  Occurrence,
  Proactivity,
  RemovedMonitor,
  SeeLess,
  SignalRef,
  Tag,
  LatestValue,
  Trigger,
  Webhook,
  WebhookView,
} from '../monitors/index.ts'
export type { PushHost, PushSubscriptionJson } from './push.ts'
export type {
  AUTO_CODE_TOKENS,
  McpConnectionInfo,
  McpMode,
  McpServer,
} from '../mcp/servers.ts'
export type {
  Connection,
  ConnectionInfo,
  PluginSecret,
  ToolAnnotations,
  ToolSettings,
  ToolInfo,
} from '../connections/index.ts'
export type {
  Answer,
  Form,
  FormContent,
  FormField,
  Question,
} from '../questions/index.ts'
export type {
  LifetimeUsage,
  RequestKind,
  Spend,
  Tokens,
  Totals,
  UsageBin,
  UsagePage,
  UsageRequest,
  UsageSummary,
} from '../usage/index.ts'
export type {
  ContextLimits,
  ContextPart,
  ContextUse,
} from '../conversation/context.ts'
export type {
  JournalLine,
  MemoryState,
  Note,
  PageState,
  Subject,
} from '../memory/index.ts'

/**
 * The documents mirrored live to clients, by name. Adding one is a line here
 * and a source in a stream; clients mirror whatever arrives.
 */
export type Documents = {
  /** The workspace's `/events`: who each Familiar is. */
  familiars: FamiliarsState
  /**
   * The workspace's `/events`: the rooms the person sees, each with its
   * newest entry, what they haven't read and its turns in progress.
   */
  rooms: RoomsState
  /** The workspace's `/events`: the person asking, as Familiars know them. */
  me: Author
  /** A Familiar's `/events`: the model its chat is on, and the level. */
  model: AgentState
  /** A Familiar's `/events`: its memory's subjects, which the roster and pages list. */
  memory: MemoryState
  schedules: SchedulesState
  /** A Familiar's `/events`: its monitors and removal records, live. */
  monitors: MonitorsState
  /** A room's `/events`: its turns in progress, live. */
  turns: RoomActivity
  /** A room's `/events`: the background jobs under way for it, live. */
  jobs: RoomJobs
}

export type DocumentName = keyof Documents

/**
 * Opens every event stream. A client that speaks another version stops
 * before applying any state; bump it on any change an older client would
 * misread.
 */
export const PROTOCOL_VERSION = 8

/**
 * Each `/events` (the workspace's, a Familiar's and a room's) is a
 * server-sent event stream of these. A room's log view and each document
 * arrive whole first (again after any reconnect), then as each commit's
 * changes, to apply in order to the last value.
 */
export type StreamEvent =
  | { event: 'protocol'; data: { version: number } }
  | { event: 'view'; data: ConversationView }
  | { event: 'ops'; data: readonly Op[] }
  | {
      event: 'document'
      data: {
        [Name in DocumentName]: {
          name: Name
          value: Readonly<Documents[Name]> | null
        }
      }[DocumentName]
    }
  | { event: 'document.ops'; data: { name: DocumentName; ops: readonly Op[] } }
  /**
   * The owner's login, whole each time it changes; null once when the host
   * manages credentials itself and offers no sign-in.
   */
  | { event: 'account'; data: AccountState | null }
  /** The room's live stream: a value of what it watches, by its place in the request. */
  | { event: 'live'; data: { source: number; update: LiveUpdate } }
