import { OpenaiSignIn } from './components/openai-sign-in'
import { ProviderKeys } from './components/provider-keys'
import { RestartNotice } from './components/restart-notice'

/**
 * The one place to connect a model provider: OpenAI through the ChatGPT
 * sign-in, which the workspace owns, then the others' API keys, which the
 * daemon keeps.
 */
export const Providers = () => (
  <div className="flex flex-1 flex-col gap-6">
    <RestartNotice />
    <OpenaiSignIn />
    <ProviderKeys />
  </div>
)
