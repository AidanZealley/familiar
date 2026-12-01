import type { ModelRef, ModelThinkingLevel } from '@familiar-ai/client'
import { useMutation, useQuery } from '@tanstack/react-query'
import { useFamiliar, useFamiliarStore } from '@/lib/familiar'
import { useIsPhone } from '@/lib/media'
import {
  defaultLevel,
  keyOf,
  modelDefaultsQuery,
  useModelOptions,
} from '@/lib/models'
import { ModelDrawer } from './components/model-drawer'
import { ModelPopover } from './components/model-popover'

/**
 * The model and reasoning level of the nearest Familiar, from one button
 * in the composer's toolbar: a popover, or on a phone a drawer. It stays
 * open while both are picked. Picking a model gives the Familiar its own, in
 * place of the workspace's default; its settings return it to the default. A
 * level picked is remembered for that model.
 */
export const ModelPicker = () => {
  const familiar = useFamiliarStore()
  const options = useModelOptions()
  const { data: defaults } = useQuery(modelDefaultsQuery)
  const phone = useIsPhone()
  // Their failures show under the composer.
  const setModel = useMutation({
    mutationKey: ['composer'],
    mutationFn: (model: ModelRef) => familiar.model.set(model),
  })
  const setLevel = useMutation({
    mutationKey: ['composer'],
    mutationFn: (level: ModelThinkingLevel) =>
      familiar.model.setThinkingLevel(level),
  })
  // Live from the conversation, so a change on another device shows here.
  const agent = useFamiliar((state) => state.model)
  const current =
    agent?.model &&
    options?.find((option) => keyOf(option.model) === keyOf(agent.model!))

  if (!options || !current || !agent.thinkingLevel) {
    return null
  }

  const Choice = phone ? ModelDrawer : ModelPopover
  return (
    <Choice
      options={options}
      current={current}
      level={agent.thinkingLevel}
      defaultLevel={defaultLevel(current, defaults?.chat)}
      onModelChange={(option) => setModel.mutate(option.model)}
      onLevelChange={(level) => setLevel.mutate(level)}
    />
  )
}
