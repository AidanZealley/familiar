import { openWorkspace } from '@familiar-ai/core'
import { createModels } from '@familiar-ai/core/models'
import { openaiProvider } from '@familiar-ai/core/models/openai'
import { codemodeSandbox, credentials, deviceId, storage } from './host.ts'

const models = createModels({ credentials })
models.setProvider(openaiProvider())

export const workspace = await openWorkspace({
  storage,
  models,
  account: {
    provider: 'openai',
    login: { getDeviceId: deviceId, agentName: 'Familiar' },
  },
  chatModel: { provider: 'openai', modelId: 'gpt-6.2-sol' },
  modelChoices: [
    {
      model: { provider: 'openai', modelId: 'gpt-6.2-sol' },
      thinkingLevel: 'low',
    },
    {
      model: { provider: 'openai', modelId: 'gpt-6-luna' },
      thinkingLevel: 'medium',
    },
  ],
  timeZone: 'Europe/London',
  codemodeSandbox,
})
