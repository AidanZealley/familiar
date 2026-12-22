import {
  AlarmIcon,
  BrainIcon,
  CpuIcon,
  DesktopTowerIcon,
  EnvelopeSimpleIcon,
  StackIcon,
  TrashIcon,
  UserIcon,
  WrenchIcon,
} from '@phosphor-icons/react'
import { useQuery } from '@tanstack/react-query'
import { connectionsQuery } from '@/components/connections'
import { sortSubjects } from '@/components/memory-pages'
import { PixelAvatar } from '@/components/pixel-avatar'
import { ScheduleList } from '@/components/schedule-list'
import { SettingsDialog } from '@/components/settings-dialog'
import { isComputer } from '@/lib/computers'
import { isEmail } from '@/lib/email'
import { useFamiliar } from '@/lib/familiar'
import { ComputerSettings } from '../computer-settings'
import { ContextSettings } from '../context-settings'
import { EmailSettings } from '../email-settings'
import { MemorySettings } from '../memory-settings'
import { ModelsSettings } from '../models-settings'
import { ProfileSettings } from '../profile-settings'
import { RemoveFamiliar } from '../remove-familiar'
import { ToolsSettings } from '../tools-settings'
import type { FamiliarDialogProps } from './types'

/** A Familiar's settings, within its context. */
export const FamiliarDialog = ({ familiar }: FamiliarDialogProps) => {
  const { id, name } = familiar
  const subjects = useFamiliar((state) => state.memory?.subjects)
  // Only where the workspace has each one's plugin.
  const { data: connections } = useQuery(connectionsQuery)
  const computers = connections?.some(isComputer)
  const email = connections?.some(isEmail)

  return (
    <SettingsDialog
      title={name}
      media={<PixelAvatar familiar={familiar} />}
      groups={[
        {
          categories: [
            {
              id: 'profile',
              label: 'Profile',
              icon: UserIcon,
              keywords: 'name portrait avatar persona',
              description: `Who ${name} is. Asking ${name} in a conversation can change these too.`,
              content: <ProfileSettings key={id} familiar={familiar} />,
            },
            {
              id: 'models',
              label: 'Models',
              icon: CpuIcon,
              keywords: 'chat memory thinking reasoning default',
              description: `What ${name} answers and remembers with. Each follows the default in Settings › Models unless it's set here.`,
              content: <ModelsSettings familiar={familiar} />,
            },
            {
              id: 'tools',
              label: 'Tools',
              icon: WrenchIcon,
              keywords: 'plugins connections mcp capabilities',
              description: `Which plugins and MCP servers ${name} uses. Add servers in Settings › Connections.`,
              content: <ToolsSettings familiar={familiar} />,
            },
            {
              id: 'context',
              label: 'Context',
              icon: StackIcon,
              keywords: 'tokens window compaction prompt cache size',
              description: `What ${name} sends with each request, and when it compacts.`,
              content: <ContextSettings familiar={familiar} />,
            },
            ...(computers
              ? [
                  {
                    id: 'computer',
                    label: 'Computer',
                    icon: DesktopTowerIcon,
                    keywords: 'browser shell docker machine',
                    description: `A browser and shell ${name} works with, beyond what plugins reach.`,
                    content: <ComputerSettings familiar={familiar} />,
                  },
                ]
              : []),
            ...(email
              ? [
                  {
                    id: 'email',
                    label: 'Email',
                    icon: EnvelopeSimpleIcon,
                    keywords: 'mailbox inbox imap gmail icloud fastmail',
                    description: `A mailbox ${name} can read.`,
                    content: <EmailSettings key={id} familiar={familiar} />,
                  },
                ]
              : []),
            {
              id: 'memory',
              label: 'Memory',
              icon: BrainIcon,
              keywords: 'notes pages profiles people forget',
              description: `What ${name} keeps from its conversations.`,
              pages: sortSubjects(subjects ?? []).map((subject) => ({
                id: subject.id,
                label: subject.name,
              })),
              content: <MemorySettings familiar={familiar} />,
            },
            {
              id: 'schedules',
              label: 'Schedules',
              icon: AlarmIcon,
              keywords: 'reminders repeat',
              description: `Reminders, and anything else ${name} does at a time. It makes them when asked, and runs each in the room it was made in.`,
              content: <ScheduleList name={name} />,
            },
          ],
        },
        {
          categories: [
            {
              id: 'remove',
              label: 'Remove',
              icon: TrashIcon,
              danger: true,
              keywords: 'delete',
              description: `Stops ${name}'s work and deletes its memory and schedules. Rooms keep what it said; its DM closes.`,
              content: <RemoveFamiliar familiar={familiar} />,
            },
          ],
        },
      ]}
    />
  )
}
