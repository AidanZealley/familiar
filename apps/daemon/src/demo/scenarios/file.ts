import { defineTool, familiar, schema } from '@familiar-ai/core'
import {
  fauxAssistantMessage,
  fauxToolCall,
} from '@familiar-ai/core/models/faux'
import type { Scenario } from './scenario.ts'

/** A tetrahedron, small enough to read here. */
const TETRAHEDRON = [
  ['0 0 0', '0 10 0', '10 0 0'],
  ['0 0 0', '10 0 0', '0 0 10'],
  ['0 0 0', '0 0 10', '0 10 0'],
  ['10 0 0', '0 10 0', '0 0 10'],
]
  .map(
    (corners) =>
      `facet normal 0 0 0\n outer loop\n${corners.map((corner) => `  vertex ${corner}\n`).join('')} endloop\nendfacet\n`,
  )
  .join('')

export const demoModel = defineTool({
  name: 'demo_model',
  description: 'Demo only: attaches a small 3D model to the reply.',
  parameters: schema.obj({}),
  execute: async (_args, _api, context) => {
    const { name } = await familiar(context).attachFile(
      'tetrahedron.stl',
      (async function* () {
        yield new TextEncoder().encode(
          `solid demo\n${TETRAHEDRON}endsolid demo\n`,
        )
      })(),
    )
    return { output: [{ type: 'text', text: `Attached ${name}.` }] }
  },
})

export const file: Scenario = {
  start: () =>
    fauxAssistantMessage(fauxToolCall('demo_model', {}), {
      stopReason: 'toolUse',
    }),
  replies: {
    demo_model: () => fauxAssistantMessage("Here's the model, ready to print."),
  },
}
