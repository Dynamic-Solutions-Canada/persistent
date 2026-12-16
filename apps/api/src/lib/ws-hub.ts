/**
 * Per-user WebSocket hub at `/ws`.
 *
 * Each socket is authenticated from the session cookie during the HTTP upgrade
 * and bound to its userId. `broadcast(userId, event)` fans an event to all of
 * that user's open clients. Events are invalidation hints for the web client's
 * TanStack Query caches (see docs/data-event-contract.md).
 *
 * Every socket has an `error` listener from the moment it arrives, to keep a dropped or
 * misbehaving connection from stopping the server.
 */
import type { Server } from 'node:http'
import type { Duplex } from 'node:stream'
import { WebSocketServer, WebSocket } from 'ws'
import type { WsEvent } from '@persistent/shared'
import { resolveUserId } from './auth-session.js'
import { describeError, logger } from './logger.js'

interface TaggedSocket extends WebSocket {
  userId?: string
  isAlive?: boolean
}

/** The largest message a client may send, in bytes. Clients only listen, so this is a formality. */
const MAX_CLIENT_MESSAGE_BYTES = 1024

export interface WsHub {
  broadcast(userId: string, event: WsEvent): void
  close(): void
}

/** Whether an upgrade request's address is the hub's; never throws. */
function isHubAddress(address: string | undefined): boolean {
  return (
    address !== undefined &&
    URL.parse(address, 'http://localhost')?.pathname === '/ws'
  )
}

/** Answer an upgrade request with an HTTP error, then close the connection once it is sent. */
function refuseUpgrade(socket: Duplex, status: string): void {
  socket.once('finish', () => socket.destroy())
  socket.end(
    `HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
  )
}

export function attachWsHub(server: Server): WsHub {
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_CLIENT_MESSAGE_BYTES,
  })

  server.on('upgrade', (request, socket, head) => {
    // Keeps a dropped connection from stopping the server. Not logged: a connection that drops
    // before it is accepted is ordinary network behaviour.
    const onSocketError = () => socket.destroy()
    socket.on('error', onSocketError)

    // Nothing else answers upgrade requests, so one left alone would stay open.
    if (!isHubAddress(request.url)) {
      refuseUpgrade(socket, '404 Not Found')
      return
    }

    // The upgrade request carries cookies; reuse the normal session resolver.
    resolveUserId(request as never)
      .then((userId) => {
        if (!userId) {
          refuseUpgrade(socket, '401 Unauthorized')
          return
        }
        // From here ws listens for the socket's errors itself.
        socket.removeListener('error', onSocketError)
        wss.handleUpgrade(request, socket, head, (ws) => {
          const tagged = ws as TaggedSocket
          tagged.userId = userId
          tagged.isAlive = true
          wss.emit('connection', tagged, request)
        })
      })
      .catch((error) => {
        // The session lookup is a Prisma call, whose error text can repeat its arguments.
        logger.warn('ws upgrade auth failed', { error: describeError(error) })
        socket.destroy()
      })
  })

  wss.on('connection', (ws: TaggedSocket) => {
    ws.on('pong', () => {
      ws.isAlive = true
    })
    // ws closes the connection itself after an error, so this only records it.
    ws.on('error', (error) => {
      logger.warn('ws client error', {
        userId: ws.userId,
        error: describeError(error),
      })
    })
  })

  // Heartbeat: drop sockets that stop responding, ping the rest.
  const heartbeat = setInterval(() => {
    for (const client of wss.clients) {
      const tagged = client as TaggedSocket
      if (tagged.isAlive === false) {
        tagged.terminate()
        continue
      }
      tagged.isAlive = false
      tagged.ping()
    }
  }, 30_000)
  heartbeat.unref()

  return {
    broadcast(userId, event) {
      const message = JSON.stringify(event)
      for (const client of wss.clients) {
        const tagged = client as TaggedSocket
        if (tagged.userId === userId && tagged.readyState === WebSocket.OPEN) {
          tagged.send(message)
        }
      }
    },
    close() {
      clearInterval(heartbeat)
      wss.close()
    },
  }
}
