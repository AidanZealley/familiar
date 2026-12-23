#!/usr/bin/env node
import { parseArgs } from 'node:util'
import { resolvePaths } from './paths.ts'

const help = `Usage: familiar [command]

Run familiar without a command for guided setup.

Commands:
  status    Show the name, service status and URLs
  rename    Change Familiar's name, optionally passing the new name
  restart   Restart the service, such as after changing your plugins
  serve     Run Familiar in the foreground
  sign-in   Sign in with ChatGPT
  update    Update the installed app and restart its service. A release
            updates to the latest release, a build of main to the latest
            build of main. --main or --release switches between them.
  snapshot  Save everything Familiar knows as one file, while it runs
  snapshots List the snapshots
  restore   Go back to a snapshot, by its name or file. Asks first, unless
            you add --yes. --even-if-damaged goes on when the current data
            can't be saved as a snapshot
  logs      Follow service logs
  uninstall Remove the service, keeping your data

Options:
  -h, --help  Show this help
`

try {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      help: { type: 'boolean', short: 'h' },
      main: { type: 'boolean' },
      release: { type: 'boolean' },
      yes: { type: 'boolean' },
      'even-if-damaged': { type: 'boolean' },
      // How the daemon takes its own; an owner's stay until deleted.
      nightly: { type: 'boolean' },
    },
  })
  const source = values.main ? 'main' : values.release ? 'release' : undefined
  if (values.help) {
    console.log(help)
  } else if (values.main && values.release) {
    throw new Error('Choose one of --main and --release.')
  } else if (source && positionals[0] !== 'update') {
    throw new Error('Only update accepts --main or --release.')
  } else if (
    (values.yes || values['even-if-damaged']) &&
    positionals[0] !== 'restore'
  ) {
    throw new Error('Only restore accepts --yes or --even-if-damaged.')
  } else if (values.nightly && positionals[0] !== 'snapshot') {
    throw new Error('Only snapshot accepts --nightly.')
  } else if (positionals.length === 0) {
    await (await import('./cli/setup.ts')).setup()
  } else if (
    positionals.length >
    (['rename', 'restore'].includes(positionals[0]!) ? 2 : 1)
  ) {
    throw new Error(
      'Only rename and restore take a name. Run familiar --help for usage.',
    )
  } else {
    switch (positionals[0]) {
      case 'status':
        ;(await import('./cli/manage.ts')).status()
        break
      case 'rename':
        await (await import('./cli/manage.ts')).rename(positionals[1])
        break
      case 'restart':
        ;(await import('./cli/manage.ts')).restart()
        break
      case 'logs':
        ;(await import('./cli/manage.ts')).logs()
        break
      case 'update':
        await (await import('./cli/update.ts')).update(source)
        break
      case 'uninstall':
        ;(await import('./cli/manage.ts')).uninstall()
        break
      case 'snapshot':
        ;(await import('./cli/snapshots.ts')).snapshot(
          values.nightly ? 'nightly' : 'manual',
        )
        break
      case 'snapshots':
        ;(await import('./cli/snapshots.ts')).snapshots()
        break
      case 'restore':
        if (positionals[1] === undefined) {
          throw new Error(
            'Say which: familiar restore <name>. Run familiar snapshots to see them.',
          )
        }
        await (
          await import('./cli/snapshots.ts')
        ).restore(positionals[1], {
          yes: values.yes,
          evenIfDamaged: values['even-if-damaged'],
        })
        break
      case 'serve': {
        // Before the daemon, which reads the settings as it's imported.
        const { openDataDir } = await import('./open-data-dir.ts')
        openDataDir(resolvePaths().dataDir)
        await (await import('./daemon.ts')).serve()
        break
      }
      case 'sign-in':
        await (await import('./cli/manage.ts')).signIn()
        break
      default:
        throw new Error(
          `Unknown command: ${positionals[0]}. Run familiar --help for usage.`,
        )
    }
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
}
