import { lookup } from 'node:dns'
import { createServer, request, type IncomingMessage } from 'node:http'
import { BlockList, connect, isIP, Socket, type LookupFunction } from 'node:net'
import type { Duplex } from 'node:stream'
import type { ProxyLog } from './proxy-log.ts'

/**
 * Where the proxy listens in its container, for HTTP and HTTPS (CONNECT) to
 * the public internet: a Unix socket in a volume every computer mounts
 * read-only, their only way out.
 */
export const PROXY_SOCKET = '/run/familiar-proxy/proxy.sock'

/** The environment variable that gives the proxy the Docker machine's own addresses. */
export const OWN_ADDRESSES = 'FAMILIAR_OWN_ADDRESSES'

/**
 * Addresses that aren't the public internet: this machine, private and
 * shared networks (Tailscale's among them), link-local, and the rest IANA
 * reserves.
 */
const RESERVED = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 3],
  ['::', 128],
  ['::1', 128],
  ['64:ff9b::', 96],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
] as const

/** An address's family, with an IPv6 address wrapping an IPv4 one as that one. */
function plain(address: string) {
  const unwrapped =
    address.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i)?.[1] ?? address
  const family = isIP(unwrapped)
  return family
    ? {
        address: unwrapped,
        type: (family === 4 ? 'ipv4' : 'ipv6') as 'ipv4' | 'ipv6',
      }
    : undefined
}

/**
 * Whether the proxy may connect to an address: one on the public internet
 * that isn't one of `own`, the Docker machine's own addresses, which may be
 * public too.
 */
export function publicOnly(own: readonly string[] = []) {
  const blocked = new BlockList()
  for (const [network, prefix] of RESERVED) {
    blocked.addSubnet(network, prefix, isIP(network) === 4 ? 'ipv4' : 'ipv6')
  }
  for (const address of own.flatMap((address) => plain(address) ?? [])) {
    blocked.addAddress(address.address, address.type)
  }
  return (address: string) => {
    const checked = plain(address)
    return !!checked && !blocked.check(checked.address, checked.type)
  }
}

/** The only ports the proxy connects to: HTTP's and HTTPS's. */
const WEB_PORTS = [80, 443]

type Allows = ReturnType<typeof publicOnly>

const notPublicError = (host: string) =>
  Object.assign(new Error(`${host} isn't on the public internet.`), {
    code: 'ENOTPUBLIC',
  })

/**
 * Resolves a name as `connect` does, refusing one that leads anywhere
 * `allows` doesn't. The connection then uses the address checked, so a name
 * can't resolve differently between the check and the connection.
 */
const checkedLookup =
  (allows: Allows): LookupFunction =>
  (hostname, options, done) =>
    lookup(hostname, { ...options, all: true }, (error, addresses) => {
      if (error) {
        return done(error, '')
      }
      if (
        !addresses.length ||
        !addresses.every(({ address }) => allows(address))
      ) {
        return done(notPublicError(hostname), '')
      }
      if (options.all) {
        return (done as (error: null, all: typeof addresses) => void)(
          null,
          addresses,
        )
      }
      done(null, addresses[0]!.address, addresses[0]!.family)
    })

/** A connection that fails with `error` as soon as it's listened to. */
function failed(error: Error) {
  const socket = new Socket()
  process.nextTick(() => socket.destroy(error))
  return socket
}

/** A connection to `host:port`, only a web port and where `allows` says. */
function connectAllowed(host: string, port: number, allows: Allows) {
  const name = host.replace(/^\[|\]$/g, '')
  if (!WEB_PORTS.includes(port)) {
    return failed(new Error(`${port} isn't a web port.`))
  }
  // `connect` looks up names only, so an address is checked here.
  if (isIP(name) && !allows(name)) {
    return failed(notPublicError(host))
  }
  return connect({ host: name, port, lookup: checkedLookup(allows) })
}

/**
 * `connectAllowed`, recorded in `log`. Without its `open` line it isn't
 * made, so a computer can't go unseen by filling the disk.
 */
function connectLogged(
  host: string,
  port: number,
  allows: Allows,
  log: ProxyLog,
) {
  const opened = new Date().toISOString()
  try {
    log({ time: opened, event: 'open', host, port })
  } catch (error) {
    console.error("Can't write the log, so refusing connections:", error)
    return failed(error as Error)
  }
  const socket = connectAllowed(host, port, allows)
  let failure: string | undefined
  socket.on('error', (error) => (failure = error.message))
  socket.on('close', () => {
    try {
      log({
        time: new Date().toISOString(),
        event: 'close',
        host,
        port,
        opened,
        up: socket.bytesWritten,
        down: socket.bytesRead,
        error: failure,
      })
    } catch (error) {
      console.error(`Can't log the end of a connection to ${host}:`, error)
    }
  })
  return socket
}

const refuse = (socket: Duplex, status: string) =>
  socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`)

/** Joins two connections, closing each when the other fails. */
function join(from: Duplex, to: Socket) {
  from.on('error', () => to.destroy())
  to.on('error', () => from.destroy())
  from.pipe(to).pipe(from)
}

/**
 * Docker computers' only way out, run beside them: an HTTP proxy (CONNECT
 * for HTTPS) listening on `listen`, a port or a Unix socket's path, to the
 * public internet only, never the Docker machine (its `own` addresses,
 * public ones included), the LAN or a tailnet, and only to web ports. Every
 * connection is recorded in `log`.
 */
export function startProxy({
  listen,
  own = [],
  log,
}: {
  listen: number | string
  own?: readonly string[]
  log: ProxyLog
}) {
  const allows = publicOnly(own)
  const proxy = createServer((incoming, outgoing) => {
    // A plain-HTTP request names its whole URL.
    const url = URL.parse(incoming.url ?? '')
    if (url?.protocol !== 'http:') {
      outgoing.writeHead(400).end()
      return
    }
    const onward = request(
      {
        method: incoming.method,
        path: url.pathname + url.search,
        headers: withoutProxyHeaders(incoming),
        createConnection: () =>
          connectLogged(url.hostname, Number(url.port || 80), allows, log),
      },
      (response) => {
        const status = response.statusCode ?? 0
        // `writeHead` throws on a status outside these.
        if (status < 100 || status > 599) {
          response.destroy()
          outgoing.writeHead(502).end()
          return
        }
        response.on('error', () => outgoing.destroy())
        outgoing.writeHead(status, response.headers)
        response.pipe(outgoing)
      },
    )
    onward.on('error', () => {
      if (!outgoing.headersSent) {
        outgoing.writeHead(403)
      }
      outgoing.end()
    })
    // Ends one its computer gave up on, which also logs it.
    outgoing.on('close', () => onward.destroy())
    incoming.pipe(onward)
  })
  proxy.on('connect', (incoming: IncomingMessage, socket: Duplex, head) => {
    // Node leaves a socket it hands over without an error listener.
    socket.on('error', () => socket.destroy())
    const target = URL.parse(`http://${incoming.url}`)
    if (!target?.port) {
      return refuse(socket, '400 Bad Request')
    }
    const onward = connectLogged(
      target.hostname,
      Number(target.port),
      allows,
      log,
    )
    onward.once('connect', () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      onward.write(head)
      join(socket, onward)
    })
    onward.once('error', () => refuse(socket, '403 Forbidden'))
    socket.on('close', () => onward.destroy())
  })

  proxy.listen(listen)
  return proxy
}

function withoutProxyHeaders(incoming: IncomingMessage) {
  const headers = { ...incoming.headers }
  delete headers['proxy-connection']
  delete headers['proxy-authorization']
  return headers
}
