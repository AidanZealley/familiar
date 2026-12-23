import {
  ArrowCircleUpIcon,
  ArrowUpIcon,
  GearSixIcon,
  BellIcon,
  CameraIcon,
  CpuIcon,
  DesktopTowerIcon,
  ArrowClockwiseIcon,
  KeyIcon,
  MicrophoneIcon,
  MonitorIcon,
  PaletteIcon,
  PlugIcon,
  SparkleIcon,
  UserIcon,
  WebhooksLogoIcon,
} from '@phosphor-icons/react'
import { useQuery } from '@tanstack/react-query'
import type { ReactElement } from 'react'
import {
  Connections,
  useConnectionPages,
  useNeedsAttention,
} from '@/components/connections'
import { NotificationSetting } from '@/components/notification-setting'
import { SettingsDialog } from '@/components/settings-dialog'
import { Badge } from '@/components/ui/badge'
import { useWebhookPages, Webhooks } from '@/components/webhooks'
import { computerLimitQuery } from '@/lib/computers'
import { displaysQuery } from '@/lib/displays'
import { useWorkspace } from '@/lib/familiar'
import { snapshotsQuery } from '@/lib/snapshots'
import { availableQuery, updateFor, updateQuery } from '@/lib/updates'
import { voiceQuery } from '@/lib/voice'
import { AppearanceSettings } from './components/appearance-settings'
import { ComputerLimit } from './components/computer-limit'
import { ComputersOverview } from './components/computers-overview'
import { DefaultTools } from './components/default-tools'
import { Displays } from './components/displays'
import { ModelDefaults } from './components/model-defaults'
import { Providers } from './components/providers'
import { RestartAction } from './components/restart-action'
import { Snapshots } from './components/snapshots'
import { Updates } from './components/updates'
import { VoiceSettings } from './components/voice-settings'
import { YourProfile } from './components/your-profile'

/** The one Settings: you and this device, then the workspace. */
export const AppSettings = () => {
  const needsYou = useNeedsAttention()
  const connectionPages = useConnectionPages()
  const webhookPages = useWebhookPages()
  const me = useWorkspace((state) => state.me)
  // Only where the daemon keeps the limit.
  const { data: maxComputers } = useQuery(computerLimitQuery)
  // Only where the daemon updates its own installation.
  const { data: update } = useQuery(updateQuery)
  // Only where the daemon keeps snapshots.
  const { data: snapshots } = useQuery(snapshotsQuery)
  // Only an installed Familiar has a newer version to offer.
  const { data: available } = useQuery({
    ...availableQuery,
    enabled: !!update?.installed,
  })
  // Only where the daemon has voice.
  const { data: voice } = useQuery(voiceQuery)
  // Only where the daemon keeps displays.
  const { data: displays } = useQuery(displaysQuery)

  return (
    <SettingsDialog
      title="Settings"
      // A tile the size of the other settings' portraits, so titles line up.
      media={
        <span className="grid size-8 shrink-0 place-items-center bg-muted">
          <GearSixIcon className="size-4" />
        </span>
      }
      groups={[
        {
          label: 'You',
          categories: [
            {
              id: 'profile',
              label: 'Profile',
              icon: UserIcon,
              keywords: 'name me rename',
              description: 'Who you are to every Familiar.',
              // Keyed by the name, so a rename from elsewhere reseeds it.
              content: me && <YourProfile key={me.name} me={me} />,
            },
            {
              id: 'appearance',
              label: 'Appearance',
              icon: PaletteIcon,
              keywords: 'theme dark light system',
              description: 'On this device.',
              content: <AppearanceSettings />,
            },
            {
              id: 'notifications',
              label: 'Notifications',
              icon: BellIcon,
              keywords: 'push device schedules',
              description: 'On this device.',
              content: <NotificationSetting />,
            },
          ],
        },
        {
          label: 'Workspace',
          categories: [
            {
              id: 'connections',
              label: 'Connections',
              icon: PlugIcon,
              keywords: 'mcp servers plugins tokens keys',
              description:
                "MCP servers and plugins. Each Familiar chooses which it uses, in its own settings' Tools.",
              badge: needsYou > 0 && (
                <Badge
                  variant="destructive"
                  aria-label={`${needsYou} need you`}
                >
                  {needsYou}
                </Badge>
              ),
              pages: connectionPages,
              content: <Connections />,
            },
            {
              id: 'webhooks',
              label: 'Webhooks',
              icon: WebhooksLogoIcon,
              keywords: 'monitors events notify url github uptime',
              description:
                'A webhook is a URL another app can call to tell Familiar when something happens. Familiars can then watch for it and let you know.',
              pages: webhookPages,
              content: <Webhooks />,
            },
            {
              id: 'defaults',
              label: 'Default tools',
              icon: SparkleIcon,
              keywords: 'new familiar capabilities',
              description:
                "What a new Familiar starts with. Each Familiar's own are in its settings.",
              content: <DefaultTools />,
            },
            {
              id: 'models',
              label: 'Models',
              icon: CpuIcon,
              keywords: 'chat memory default thinking',
              description:
                "What every Familiar answers and remembers with, unless it has its own in its settings' Models.",
              content: <ModelDefaults />,
            },
            {
              id: 'providers',
              label: 'Providers',
              icon: KeyIcon,
              keywords:
                'api keys chatgpt sign in sign out openai anthropic claude google gemini xai grok openrouter',
              description:
                "Where Familiars' models come from: your ChatGPT subscription, or a provider's API key.",
              content: <Providers />,
            },
            ...(voice
              ? [
                  {
                    id: 'voice',
                    label: 'Voice',
                    icon: MicrophoneIcon,
                    keywords: 'dictation dictate microphone speech openrouter',
                    description:
                      'Dictating into the composer, and Familiars’ voices.',
                    content: (
                      // Keyed by what's saved, so a change from elsewhere reseeds it.
                      <VoiceSettings
                        key={JSON.stringify(voice.setting)}
                        voice={voice}
                      />
                    ),
                  },
                ]
              : []),
            ...(displays
              ? [
                  {
                    id: 'displays',
                    label: 'Displays',
                    icon: MonitorIcon,
                    keywords: 'screen tv echo show tablet kitchen room',
                    description:
                      'Screens around your home that show a Familiar, such as a TV or an Echo Show.',
                    content: <Displays />,
                  },
                ]
              : []),
            ...(maxComputers != null
              ? [
                  {
                    id: 'computers',
                    label: 'Computers',
                    icon: DesktopTowerIcon,
                    keywords: 'computer limit docker browser shell',
                    description:
                      "Familiars' computers, and how many they may have. Each Familiar's own is in its settings' Computer.",
                    content: (
                      <div className="flex flex-1 flex-col gap-8">
                        <ComputersOverview />
                        {/* Keyed by the limit, so a change from elsewhere reseeds it. */}
                        <ComputerLimit
                          key={maxComputers}
                          maxComputers={maxComputers}
                        />
                      </div>
                    ),
                  },
                ]
              : []),
            ...(snapshots
              ? [
                  {
                    id: 'snapshots',
                    label: 'Snapshots',
                    icon: CameraIcon,
                    badge: snapshots.nightlyProblem && (
                      <Badge
                        variant="destructive"
                        aria-label="The nightly snapshot failed"
                      >
                        !
                      </Badge>
                    ),
                    keywords: 'backup back up restore undo nightly save',
                    description:
                      'Everything Familiar knows, saved each night at about 03:00. Restoring one takes Familiar back to how it was then. The last 7 nightly ones are kept, and yours until you delete them.',
                    content: <Snapshots />,
                  },
                ]
              : []),
            ...(update
              ? [
                  {
                    id: 'updates',
                    label: 'Updates',
                    icon: ArrowCircleUpIcon,
                    // Quiet, as Connections' count is, but not in the danger colour: nothing's wrong.
                    badge: updateFor(update.installed, available) && (
                      <Badge
                        variant="info"
                        // As narrow as a count's.
                        className="px-1.5"
                        aria-label="Update available"
                      >
                        <ArrowUpIcon weight="bold" />
                      </Badge>
                    ),
                    keywords: 'version update upgrade release main restart',
                    description:
                      'The version Familiar runs, and updating it. Familiar restarts to finish.',
                    content: <Updates />,
                  },
                ]
              : []),
          ],
        },
        // Only where the daemon can say whether it can restart itself.
        ...(update
          ? [
              {
                label: 'Actions',
                actions: [
                  {
                    id: 'restart',
                    label: 'Restart',
                    icon: ArrowClockwiseIcon,
                    keywords: 'restart reload service keys plugins',
                    render: (link: ReactElement) => (
                      <RestartAction link={link} info={update} />
                    ),
                  },
                ],
              },
            ]
          : []),
      ]}
    />
  )
}
