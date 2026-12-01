import type { Models } from '@earendil-works/pi-ai'
import type { ModelChoice } from '@familiar-ai/core'

/**
 * The models this installation may offer, each starting on its maker's
 * default reasoning level: OpenAI's as its ChatGPT sign-in sets them, and
 * medium where none is documented. `{version}` makes an entry a family,
 * which offers its newest version in Pi's catalogue, so upgrading Pi updates
 * it. OpenRouter is here for open-weight models, the main Chinese families'
 * flagships, named exactly as the catalogue can't say which are open. Only
 * those whose provider has a credential are offered (see `offeredModels`),
 * everywhere: the chat picker, the memory model setting, its default level
 * and its compaction thresholds. The first offered is the default chat model.
 */
const MODELS: [
  provider: string,
  id: string,
  thinkingLevel: ModelChoice['thinkingLevel'],
][] = [
  ['openai', 'gpt-{version}-sol', 'low'],
  ['openai', 'gpt-{version}-terra', 'low'],
  ['openai', 'gpt-{version}-luna', 'medium'],
  ['openai', 'gpt-{version}-astra', 'low'],
  ['anthropic', 'claude-fable-{version}', 'high'],
  ['anthropic', 'claude-opus-{version}', 'medium'],
  ['anthropic', 'claude-sonnet-{version}', 'high'],
  ['anthropic', 'claude-haiku-{version}', 'medium'],
  ['google', 'gemini-{version}-argon', 'medium'],
  ['google', 'gemini-{version}-carbon', 'medium'],
  ['google', 'gemini-{version}-neon', 'high'],
  ['google', 'gemini-{version}-hydrogen', 'high'],
  ['google', 'gemini-{version}-flash', 'medium'],
  ['google', 'gemini-flash-lite-latest', 'medium'],
  ['xai', 'grok-{version}', 'high'],
  ['openrouter', 'deepseek/deepseek-v4-pro', 'high'],
  ['openrouter', 'moonshotai/kimi-k3', 'max'],
  ['openrouter', 'z-ai/glm-5.3', 'max'],
  ['openrouter', 'minimax/minimax-m3', 'medium'],
  ['openrouter', 'qwen/qwen3.8-2.4t-a95b', 'xhigh'],
]

/**
 * Which version of `family` a model is, as a number that orders them, or
 * undefined if it isn't one. Short numbers only, so a dated snapshot such as
 * `claude-opus-4-5-20251101` isn't a version, nor a variant with a suffix.
 */
function versionOf(family: string, modelId: string) {
  const [before, after] = family.split('{version}')
  if (!modelId.startsWith(before) || !modelId.endsWith(after)) {
    return undefined
  }
  const version = modelId.slice(before.length, modelId.length - after.length)
  const match = /^(\d{1,2})(?:[.-](\d{1,2}))?$/.exec(version)
  return match ? Number(match[1]) * 100 + Number(match[2] ?? 0) : undefined
}

/**
 * Every model this installation may offer, from `models`' catalogue. A
 * family's choice replaces its other versions, so what chose one follows it.
 */
export function modelChoicesIn(
  models: Pick<Models, 'getModels'>,
): ModelChoice[] {
  return MODELS.map(([provider, id, thinkingLevel]) => {
    if (!id.includes('{version}')) {
      return { model: { provider, modelId: id }, thinkingLevel }
    }
    const [newest] = models
      .getModels(provider)
      .flatMap((model) => {
        const version = versionOf(id, model.id)
        return version === undefined ? [] : [{ id: model.id, version }]
      })
      .sort((a, b) => b.version - a.version)
    if (!newest) {
      throw new Error(`No ${provider} model in the catalogue is ${id}.`)
    }
    return {
      model: { provider, modelId: newest.id },
      thinkingLevel,
      replaces: (model) =>
        model.provider === provider &&
        model.modelId !== newest.id &&
        versionOf(id, model.modelId) !== undefined,
    }
  })
}
