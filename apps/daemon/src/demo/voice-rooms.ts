import { openVoiceRooms } from '../voice-rooms.ts'

const STARTS_IN_MS = 800

/**
 * Pretend voice devices, so a display's Talk can be tried without any: one in
 * the Kitchen that listens, though it hears nothing, and one in the Office
 * that's always busy.
 */
export const demoVoiceRooms = () => {
  const rooms = openVoiceRooms()
  const devices = rooms.connect({
    send: ({ id, room }) =>
      void setTimeout(
        () =>
          devices.hear(
            room === 'Office'
              ? { type: 'failed', id, reason: 'busy' }
              : { type: 'listening', id },
          ),
        STARTS_IN_MS,
      ),
    close: () => {},
  })
  devices.hear({ type: 'rooms', rooms: ['Kitchen', 'Office'] })
  return rooms
}
