import type { Provider } from '@earendil-works/pi-ai/models'
import type { ModelChoice } from '@familiar-ai/core'
import { createModels } from '@familiar-ai/core/models'
import {
  fauxAssistantMessage,
  fauxToolCall,
} from '@familiar-ai/core/models/faux'
import {
  keepNothing,
  scriptedModels,
  type ScriptedRequest,
} from '@familiar-ai/core/models/scripted'
import type { DemoClock } from './clock.ts'
import type { Script } from './household/script.ts'
import { markdownReply, tool, slow, error } from './scenarios/chat.ts'
import { ask } from './scenarios/ask.ts'
import { card } from './scenarios/card.ts'
import { compact } from './scenarios/compaction.ts'
import { computer } from './scenarios/computer.ts'
import { key } from './scenarios/connections.ts'
import { display } from './scenarios/display.ts'
import { file } from './scenarios/file.ts'
import { isJob, job, jobReply, jobReported } from './scenarios/job.ts'
import { login } from './scenarios/login.ts'
import { mcp, script } from './scenarios/mcp.ts'
import { memory } from './scenarios/memory.ts'
import { remind, scheduledReply } from './scenarios/schedules.ts'
import type { Scenario } from './scenarios/scenario.ts'

const scenarios = {
  tool,
  memory,
  remind,
  key,
  mcp,
  script,
  ask,
  card,
  slow,
  compact,
  // Before `computer`, which a message about a display may also mention.
  display,
  computer,
  file,
  job,
  login,
  error,
}
const replies: NonNullable<Scenario['replies']> = Object.assign(
  {},
  ...Object.values(scenarios).map((scenario) => scenario.replies),
)

/**
 * How many images came with the message a request answers: the newest
 * person's message, which a recall note may follow.
 */
const imagesIn = ({ context }: ScriptedRequest) => {
  const input = context.messages.findLast(
    (message) =>
      message.role === 'user' &&
      Array.isArray(message.content) &&
      message.content.some(
        (part) =>
          part.type === 'text' && part.text.startsWith('[Message from '),
      ),
  )
  return Array.isArray(input?.content)
    ? input.content.filter((part) => part.type === 'image').length
    : 0
}

/** The scenarios' answers to anything the household's script doesn't cover. */
function scenarioReply(request: ScriptedRequest) {
  if (isJob(request)) {
    return jobReply(request)
  }
  switch (request.type) {
    case 'background':
      return fauxAssistantMessage('The person tried the demo scenarios.')
    case 'memory':
      return keepNothing(request.call)
    case 'job-report':
      return jobReported(request)
    // Its own requests are answered above.
    case 'job':
    case 'scheduled':
      return scheduledReply()
    case 'reply':
      // Other Familiars' replies pass, so a room's chain ends.
      return fauxAssistantMessage(fauxToolCall('stay_quiet', {}), {
        stopReason: 'toolUse',
      })
    case 'tool-result':
      return (
        replies[request.name]?.(request.output, request.context) ??
        fauxAssistantMessage(request.output)
      )
    case 'message': {
      const images = imagesIn(request)
      if (images) {
        return fauxAssistantMessage(
          `I can see the ${images === 1 ? 'image' : `${images} images`} you sent${request.text ? `, with "${request.text}"` : ''}.`,
        )
      }
      const matched = Object.entries(scenarios).find(([word]) =>
        new RegExp(`\\b${word}\\b`).test(request.text.toLowerCase()),
      )
      return matched
        ? matched[1].start(request.context)
        : fauxAssistantMessage(markdownReply)
    }
  }
}

type DemoModel = { id: string; name: string; reasoning: boolean }

/**
 * The scripted models, by provider, so the model picker has real choices to
 * lay out: several providers, and a name too long for the composer. All
 * answer alike.
 */
const demoModels: Record<string, DemoModel[]> = {
  faux: [
    { id: 'faux-1', name: 'Faux One', reasoning: true },
    { id: 'faux-2', name: 'Faux Two', reasoning: true },
  ],
  openai: [
    { id: 'gpt-sol', name: 'GPT Sol', reasoning: true },
    { id: 'gpt-terra', name: 'GPT Terra', reasoning: true },
  ],
  anthropic: [
    { id: 'claude-opus', name: 'Claude Opus', reasoning: true },
    { id: 'claude-haiku', name: 'Claude Haiku', reasoning: false },
  ],
  google: [{ id: 'gemini-flash', name: 'Gemini Flash', reasoning: true }],
  xai: [{ id: 'grok', name: 'Grok', reasoning: true }],
  openrouter: [
    {
      id: 'deepseek/deepseek-pro',
      name: 'DeepSeek: DeepSeek Pro With a Very Long Name 0423',
      reasoning: true,
    },
    { id: 'z-ai/glm', name: 'Z.ai: GLM', reasoning: true },
  ],
}

export const demoModelChoices: ModelChoice[] = Object.entries(
  demoModels,
).flatMap(([provider, models]) =>
  models.map(({ id, reasoning }) => ({
    model: { provider, modelId: id },
    thinkingLevel: reasoning ? 'medium' : 'off',
  })),
)

/**
 * Signing in to the demo's provider: it asks for nothing and stores a login
 * that never expires, in memory. Requests need it as they would a real
 * provider's, so the model account can be signed out of and back into.
 */
const demoLogin: NonNullable<Provider['auth']['oauth']> = {
  name: 'Faux',
  login: async () => ({
    type: 'oauth',
    access: 'faux',
    refresh: 'faux',
    expires: Number.MAX_SAFE_INTEGER,
  }),
  refresh: async (credential) => credential,
  toAuth: async () => ({}),
}

/**
 * The demo's models: the household's script, else the scenarios, each reply
 * dated by the demo's clock. Replies stream at a readable pace, but fast
 * enough that a whole one doesn't drag, except while the clock is catching
 * up: the seed writing the household's history, which nobody watches, gets
 * them at once.
 */
export function createDemoModels(script: Script, clock: DemoClock) {
  const respond = async (request: ScriptedRequest) => ({
    ...(await (script.reply(request, !clock.catchingUp()) ??
      scenarioReply(request))),
    timestamp: clock.now(),
  })
  const models = createModels()
  for (const [provider, definitions] of Object.entries(demoModels)) {
    const scripted = (tokensPerSecond?: number) =>
      scriptedModels(respond, {
        provider,
        models: definitions,
        tokensPerSecond,
      }).getProvider(provider)!
    const paced = scripted(40)
    const instant = scripted()
    const current = () => (clock.catchingUp() ? instant : paced)
    models.setProvider(
      Object.assign(Object.create(paced), {
        ...(provider === 'faux' && { auth: { oauth: demoLogin } }),
        stream: (...args: Parameters<typeof paced.stream>) =>
          current().stream(...args),
        streamSimple: (...args: Parameters<typeof paced.streamSimple>) =>
          current().streamSimple(...args),
      }),
    )
  }
  return models
}
