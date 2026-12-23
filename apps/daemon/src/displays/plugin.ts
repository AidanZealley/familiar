import {
  definePlugin,
  defineTool,
  familiar,
  schema,
  type Workspace,
} from '@familiar-ai/core'
import { sameWords, type Displays } from './displays.ts'

export const DISPLAYS = 'displays'
export const SHOW_ON_DISPLAY = 'show_on_display'

/** What to tell the model, once `show` is on a display. */
const shown = {
  chat: 'you and your latest message',
  desktop: "your computer's desktop",
  browser: 'your browser',
  home: 'Home',
}

const answer = (text: string, isError = false) => ({
  output: [{ type: 'text' as const, text }],
  ...(isError && { isError }),
})

/**
 * Lets a Familiar put itself, its computer or Home on the home's screens.
 * `workspace` says who has a computer: a promise, as plugins are made before
 * their workspace, and a call it resumes as it opens may come first.
 */
export const displaysPlugin = (
  displays: Pick<Displays, 'list' | 'show'>,
  workspace: Promise<Pick<Workspace, 'familiars'>>,
) =>
  definePlugin({
    name: DISPLAYS,
    title: 'Displays',
    tools: [
      defineTool({
        name: SHOW_ON_DISPLAY,
        description:
          "Changes what one of the home's displays shows, such as a kitchen TV: you with your latest message, your computer or browser live, or Home, which shows everyone. Cards and pictures you send appear by themselves on a display showing you, in front of your computer.",
        parameters: schema.obj({
          display: schema.str({
            description:
              'Its name, such as "Kitchen TV". If you don\'t know it, a wrong one lists them.',
          }),
          show: schema.oneOf(['chat', 'computer', 'browser', 'home'], {
            description:
              '"chat" moves you there, or puts only your computer away. "computer" is your desktop. "home" closes whatever is there.',
          }),
        }),
        replay: 'safe',
        execute: async ({ display: name, show }, _api, context) => {
          const id = await familiar(context).familiarId()
          const part =
            show === 'computer'
              ? 'desktop'
              : show === 'browser'
                ? 'browser'
                : null
          if (part) {
            const { familiars } = await workspace
            const has = await familiars.get(id)?.capabilities()
            if (!has?.plugins.includes('computer')) {
              return answer(
                "You don't have a computer, so nothing changed. The person can turn on Computer in your Tools settings.",
                true,
              )
            }
          }
          // Read last, so nothing changes between this and showing it.
          const all = displays.list().displays
          const display = all.find((each) => sameWords(each.name, name))
          if (!display) {
            const list = all.map(
              (each) => `- ${each.name}, in ${each.location}`,
            )
            return answer(
              list.length
                ? [
                    `There's no display called ${name}. There are:`,
                    ...list,
                  ].join('\n')
                : 'There are no displays. The person can add one in Settings › Displays.',
              true,
            )
          }
          if (!display.online) {
            return answer(
              `${display.name} is disconnected, so nothing changed. Its screen may be off.`,
              true,
            )
          }
          displays.show(
            display.id,
            show === 'home'
              ? { kind: 'home' }
              : { kind: 'familiar', familiar: id, computer: part },
          )
          return answer(
            `${display.name} now shows ${shown[part ?? (show === 'home' ? 'home' : 'chat')]}.`,
          )
        },
      }),
    ],
  })
