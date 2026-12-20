import type { JsonValue } from '@earendil-works/chord/json'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import type { Harness } from '@earendil-works/pi-durable'
import { mcpServerOfTool } from '../mcp/connection.ts'
import type { McpResources } from '../mcp/manager.ts'
import { WATCHING_KIND } from '../rooms/log.ts'
import { argsProblem, canRead, type ToolRunsApi } from '../tool-runs/index.ts'
import type { FamiliarId } from '../workspace/familiars.ts'
import type { PostRoom } from './delivery.ts'
import { readValue, type Evaluator } from './evaluator.ts'
import {
  addMonitor,
  MonitorError,
  type AddedMonitor,
  type MadeBy,
  type MonitorProblem,
  type NewMonitor,
  type Uses,
} from './monitors.ts'
import { monitorProblems } from './validation.ts'
import { sourceKey } from './webhooks.ts'

type CreationOptions = {
  live: boolean
  now: () => number
  tools: Pick<ToolRunsApi, 'list'>
  uses: Uses
  resources: Pick<McpResources, 'read'>
  post: PostRoom
}

export function createMonitorFactory(
  harness: Harness,
  evaluator: Evaluator,
  options: CreationOptions,
) {
  const context = BACKGROUND_CONTEXT
  const { now, tools } = options

  // Validate the proposed calls without running them. Delivery reads the
  // camera only when the monitor fires.
  const checkTools = async (
    familiar: FamiliarId,
    { actions = [], picture }: NewMonitor,
  ) => {
    const problems: MonitorProblem[] = []
    if (!actions.length && !picture) {
      return { actions, problems }
    }
    const available = await tools.list(familiar)
    const checked = actions.map(({ destructive: _, ...action }, index) => {
      const tool = available.find(({ name }) => name === action.tool)
      if (!tool) {
        problems.push({
          code: 'unknown_tool',
          path: `actions[${index}].tool`,
          message: `${action.tool} is not one of this Familiar's tools.`,
        })
        return action
      }
      const problem = argsProblem(tool, action.args)
      if (problem) {
        problems.push({
          code: 'args',
          path: `actions[${index}].args`,
          message: problem,
        })
      }
      return tool.annotations?.destructiveHint === true
        ? { ...action, destructive: true as const }
        : action
    })
    if (picture) {
      const tool = available.find(({ name }) => name === picture.tool)
      // No tools from this server may mean it is offline. The commit
      // still checks that the Familiar has access to the connection.
      const server = mcpServerOfTool(picture.tool)
      const invalid = tool
        ? !canRead(tool) || argsProblem(tool, picture.args) !== undefined
        : available.some(({ name }) => mcpServerOfTool(name) === server)
      if (invalid) {
        problems.push({
          code: 'access',
          path: 'picture.tool',
          message: `${picture.tool} can't be read: it must be one of this Familiar's read-only tools, not set to ask first, and its args must fit.`,
        })
      }
    }
    return { actions: checked, problems }
  }

  // A failed read leaves the value unknown. A resource without subscription
  // support cannot drive a monitor at all.
  const readOnce = async (familiar: FamiliarId, monitor: NewMonitor) => {
    const read = new Map<string, JsonValue | undefined>()
    const problems: MonitorProblem[] = []
    for (const [name, ref] of Object.entries(monitor.signals)) {
      const key = sourceKey(ref)
      if ('webhook' in ref || read.has(key)) {
        continue
      }
      // Not a connection it uses: the commit says so, and nothing is sent.
      if (
        !(await harness.commit(
          (tx) => options.uses(tx, familiar, ref.connection, 'resource'),
          context,
        ))
      ) {
        continue
      }
      const result = await options.resources.read({
        connection: ref.connection,
        uri: ref.resource,
      })
      if (result.outcome === 'unavailable') {
        problems.push({
          code: 'access',
          path: `signals.${name}.resource`,
          message: `${ref.resource} can't be subscribed to: ${ref.connection} must let clients subscribe to its resources.`,
        })
      }
      read.set(
        key,
        result.outcome === 'read' ? readValue(result.text) : undefined,
      )
    }
    return { read, problems }
  }

  // Check external sources before entering the evaluator. The monitor and
  // any automatic setup announcement are then committed together.
  return async (
    familiar: FamiliarId,
    monitor: NewMonitor,
    by: MadeBy,
  ): Promise<AddedMonitor> => {
    if (!options.live) {
      throw new MonitorError("This host can't run monitors.")
    }
    const problems = monitorProblems(monitor)
    if (problems.length) {
      throw new MonitorError(problems)
    }
    const { actions, problems: unfit } = await checkTools(familiar, monitor)
    const step = typeof by === 'object' ? by : undefined
    const { read, problems: unread } = await readOnce(familiar, monitor)
    // In the mailbox, so no message comes between its checks and its start.
    return evaluator.change(
      async (tx) => {
        const added = await addMonitor(
          tx,
          familiar,
          { ...monitor, actions },
          now(),
          {
            uses: options.uses,
            resource: (ref) => read.get(sourceKey(ref)),
            found: [...unfit, ...unread],
            by,
          },
        )
        if (step) {
          await options.post(
            tx,
            added.monitor.room,
            {
              kind: WATCHING_KIND,
              data: {
                familiar,
                monitor: added.monitor.id,
                about: step.about,
                at: now(),
              },
            },
            `monitor:${added.monitor.id}`,
          )
        }
        return added
      },
      // Automatic and already true: the person knows; tell them of the next time.
      ({ monitor: { id, trigger }, values, holds }) =>
        step && trigger.kind === 'state' && holds ? [{ id, values }] : [],
    )
  }
}
