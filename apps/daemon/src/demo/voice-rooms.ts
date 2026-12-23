import { openVoiceRooms } from '../voice-rooms.ts'

const STARTS_IN_MS = 800

const BUSY = 'Busy room'

/**
 * Pretend voice devices, so a display's Talk can be tried without any. They
 * listen, though they hear nothing, except the one that's always busy.
 */
export const demoVoiceRooms = () => {
  const rooms = openVoiceRooms()
  const devices = rooms.connect({
    send: ({ id, room }) =>
      void setTimeout(
        () =>
          devices.hear(
            room === BUSY
              ? { type: 'failed', id, reason: 'busy' }
              : { type: 'listening', id },
          ),
        STARTS_IN_MS,
      ),
    close: () => {},
  })
  devices.hear({ type: 'rooms', rooms: ['Kitchen', 'Office', BUSY] })
  return rooms
}
