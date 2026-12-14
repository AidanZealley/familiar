import { defineWebSocketHelper, WSContext } from 'hono/ws'

/**
 * Hono's `upgradeWebSocket` for Workers, for `createHttpApi`'s option of the
 * same name. Plugins' routes rely on what Hono's own Workers adapter leaves
 * out: `onOpen` runs, and binary messages arrive as `ArrayBuffer`s, as on Node.
 */
export const upgradeWebSocket = defineWebSocketHelper<WebSocket>(
  (c, events) => {
    if (c.req.header('upgrade')?.toLowerCase() !== 'websocket') {
      return
    }
    const { 0: client, 1: server } = new WebSocketPair()
    server.binaryType = 'arraybuffer'
    const ws = new WSContext<WebSocket>({
      raw: server,
      url: c.req.url,
      protocol: server.protocol,
      get readyState() {
        return server.readyState as WSContext['readyState']
      },
      send: (data) => server.send(data),
      close: (code, reason) => server.close(code, reason),
    })
    server.addEventListener('message', (event) => events.onMessage?.(event, ws))
    server.addEventListener('close', (event) => events.onClose?.(event, ws))
    server.addEventListener('error', (event) => events.onError?.(event, ws))
    server.accept()
    // Already open this side; what it sends waits for the client to connect.
    events.onOpen?.(new Event('open'), ws)
    return new Response(null, { status: 101, webSocket: client })
  },
)
