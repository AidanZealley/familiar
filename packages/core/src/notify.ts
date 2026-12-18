import type { Author } from './conversation/message.ts'

/**
 * Notifications: what Familiar asks its host to show. The host decides who
 * sees each one and how, such as through Web Push or its own system.
 */

/** What a host is asked to show: the same for whoever it shows it to. */
export type Notification = { title: string; body: string; url?: string }

/**
 * Where a notification came from, for the host to choose its audience,
 * tenant and how it delivers: a schedule, or a monitor's notice. `creator`
 * is the one who made it, stored with it so a restart can't lose it; it is
 * attribution, not a recipient. Undefined for schedules made without one,
 * such as before creators were recorded.
 */
export type NotificationContext =
  | { scheduleId: string; creator: Author | undefined }
  | {
      monitorId: string
      creator: Author | undefined
      /**
       * How proactively the person wants to hear of it: a host may deliver
       * follow-up more insistently. Quiet monitors never notify.
       */
      proactivity: 'notify' | 'follow-up'
      /**
       * What it tells of: an occurrence firing, follow-up's one repeat of
       * it while still unresolved, or its resource gone silent (no data).
       * A host may let each replace the monitor's last notification.
       */
      about: 'fired' | 'repeat' | 'silent'
    }

/**
 * Delivers a notification. Scheduled runs and notices pass their
 * `context`; plugins' notifications come without one.
 */
export type Notify = (
  notification: Notification,
  context?: NotificationContext,
) => Promise<void>
