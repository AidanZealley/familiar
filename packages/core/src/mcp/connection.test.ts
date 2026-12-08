import type { Tool } from '@modelcontextprotocol/client'
import { expect, test } from 'vitest'
import { mcpExtension } from './connection.ts'
import { AUTO_CODE_TOKENS } from './servers.ts'

const tool = (name: string, description = `Does ${name}.`): Tool => ({
  name,
  description,
  inputSchema: { type: 'object' },
})
const call = () => Promise.reject(new Error('Not called here.'))
const install = (
  tools: Tool[],
  choices: Parameters<typeof mcpExtension>[2],
  instructions?: string,
) => mcpExtension('linear', tools, choices, call, instructions)

test('eager offers plain tools; code keeps them for scripts under a namespace; turned-off tools are left out', () => {
  const tools = [tool('save_issue'), tool('list_issues'), tool('delete_issue')]
  const settings = { delete_issue: { enabled: false } }

  const eager = install(tools, { mode: 'eager', settings })
  expect(eager.effectiveMode).toBe('eager')
  expect(eager.extension.namespace).toBeUndefined()
  expect(eager.extension.tools?.map((t) => [t.name, t.callers])).toEqual([
    ['mcp__linear__save_issue', undefined],
    ['mcp__linear__list_issues', undefined],
  ])

  const code = install(
    tools,
    { mode: 'code', settings },
    'Linear: issues and projects.\nUse list_issues first.',
  )
  expect(code.extension.namespace).toEqual({
    name: 'linear',
    description:
      'Linear: issues and projects. Tools tools.mcp__linear__<name>: save_issue, list_issues',
    instructions: 'Linear: issues and projects.\nUse list_issues first.',
  })
  expect(code.extension.tools?.map((t) => [t.name, t.callers])).toEqual([
    ['mcp__linear__save_issue', ['tools']],
    ['mcp__linear__list_issues', ['tools']],
  ])
  expect(code.extension.tools?.some((t) => t.deferred)).toBe(false)
  // Weight counts only what would be offered.
  expect(code.weight).toBe(eager.weight)
})

test('with no mode chosen, a server heavier than AUTO_CODE_TOKENS is in code mode', () => {
  const light = install([tool('get_weather')], { settings: {} })
  expect(light.effectiveMode).toBe('eager')
  expect(light.extension.namespace).toBeUndefined()

  const big = [tool('save_issue', 'x'.repeat(AUTO_CODE_TOKENS * 4))]
  const heavy = install(big, { settings: {} })
  expect(heavy.weight).toBeGreaterThan(AUTO_CODE_TOKENS)
  expect(heavy.effectiveMode).toBe('code')
  // The owner's choice wins over weight.
  expect(install(big, { mode: 'eager', settings: {} }).effectiveMode).toBe(
    'eager',
  )
})
