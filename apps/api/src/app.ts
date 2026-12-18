/**
 * Express app wiring: security middleware, CORS, body parsing, the session
 * resolver, the API routers, and the JSON error handler. The HTTP server +
 * WebSocket hub + scheduler are started in server.ts.
 */
import { localizedError } from './lib/localized-error.js'
import { requestLocale } from './lib/request-locale.js'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import express, {
  type NextFunction,
  type Request,
  type Response,
} from 'express'
import cors from 'cors'
import helmet from 'helmet'
import { clientOrigins, env } from './lib/env.js'
import { attachUser } from './lib/auth-middleware.js'
import { HttpError } from './lib/http-error.js'
import { contentSecurityDirectives } from './lib/content-security.js'
import { describeError, logger } from './lib/logger.js'
import { looksLikeFilePath, sendMissingFile } from './lib/missing-file.js'
import { relyingParty } from './lib/webauthn.js'
import { authRouter } from './routes/auth.js'
import { sessionMoveRouter } from './routes/session-move.js'
import { browserSignInRouter } from './routes/browser-sign-in.js'
import { remindersRouter } from './routes/reminders.js'
import { sharesRouter } from './routes/shares.js'
import { assignmentsRouter } from './routes/assignments.js'
import { requestsRouter } from './routes/requests.js'
import { occurrencesRouter } from './routes/occurrences.js'
import { pushRouter } from './routes/push.js'
import { syncRouter } from './routes/sync.js'
import { appReleaseRouter } from './routes/app-release.js'
import { adminRouter } from './routes/admin.js'
import { clientUsageRouter } from './routes/client-usage.js'
import { announcementsRouter } from './routes/announcements.js'
import { oauthRouter } from './routes/oauth.js'
import { oauthConsentRouter } from './routes/oauth-consent.js'
import { mcpRouter } from './routes/mcp.js'
import { directoryVerificationRouter } from './routes/directory-verification.js'
import {
  analyticsCspSources,
  getClientAnalyticsConfig,
} from './lib/analytics.js'

/**
 * The related passkey origins to publish, or none when CLIENT_ORIGIN cannot be read.
 *
 * A malformed origin must not stop the whole API from starting: the passkey routes report the
 * same configuration error when they are used, as they did before this file existed.
 */
function relatedPasskeyOrigins(): string[] {
  try {
    return relyingParty().relatedOrigins
  } catch (error) {
    logger.error('related passkey origins unavailable', describeError(error))
    return []
  }
}

export function createApp() {
  // The analytics origin joins the CSP only when Umami is configured (lib/analytics.ts).
  const analyticsSources = analyticsCspSources(env)
  const app = express()
  // Behind a reverse proxy in production: trust X-Forwarded-* for req.ip and secure cookies.
  app.set('trust proxy', 1)
  // CSP: same-origin plus the named exceptions in lib/content-security.ts.
  app.use(
    helmet({
      contentSecurityPolicy: {
        useDefaults: true,
        directives: contentSecurityDirectives(analyticsSources),
      },
      // Google Identity Services signs in via a popup that must postMessage the
      // credential back to us; the default COOP 'same-origin' severs that link
      // (leaving a blank accounts.google.com/gsi/transform popup).
      crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' },
    }),
  )
  app.use(
    cors({
      origin: clientOrigins.length > 0 ? clientOrigins : true,
      credentials: true,
    }),
  )
  app.use(express.json({ limit: '256kb' }))

  app.get('/api/health', (_request, response) => {
    response.json({ ok: true })
  })

  // Public: whether the web app should load the browser-only visit counter, and its settings.
  app.get('/api/analytics-config', (_request, response) => {
    response.json({ analytics: getClientAnalyticsConfig(env) })
  })

  // Agent access (docs/agent-access-architecture.md): the OAuth server and the MCP
  // endpoint authenticate with bearer tokens only, so they sit before the session
  // resolver and never read the cookie. No /api route accepts a bearer token.
  app.use(oauthRouter)
  app.use(mcpRouter)
  app.use(directoryVerificationRouter)

  // Resolve the session cookie into request.userId for every API request.
  app.use(attachUser)

  app.use('/api/auth/move', sessionMoveRouter)
  app.use('/api/auth/desktop', browserSignInRouter)
  app.use('/api/auth', authRouter)
  app.use('/api/reminders', remindersRouter)
  app.use('/api/shares', sharesRouter)
  app.use('/api/assignments', assignmentsRouter)
  app.use('/api/requests', requestsRouter)
  app.use('/api/occurrences', occurrencesRouter)
  app.use('/api/push', pushRouter)
  app.use('/api/sync', syncRouter)
  app.use('/api/app', appReleaseRouter)
  app.use('/api/admin', adminRouter)
  app.use('/api/client-usage', clientUsageRouter)
  app.use('/api/announcements', announcementsRouter)
  app.use('/api/oauth', oauthConsentRouter)

  // 404 for unknown API routes.
  app.use('/api', (request, response) => {
    response
      .status(404)
      .json(localizedError('Not found.', requestLocale(request)))
  })

  // Related Origin Requests: the web origins outside the passkey id's domain that may use its
  // passkeys (lib/webauthn.ts). Browsers fetch this from the id's host, which this API also
  // serves, so it is answered on every host. Absent while every origin is inside the domain.
  // Sent as a Buffer so Express keeps the exact `application/json` type, as for assetlinks.
  // The browser fetches it on behalf of another site, so it is readable cross-origin: helmet's
  // default `Cross-Origin-Resource-Policy: same-origin` would otherwise apply, and the list is
  // public anyway.
  const relatedOrigins = relatedPasskeyOrigins()
  if (relatedOrigins.length > 0) {
    const relatedOriginsBody = Buffer.from(
      JSON.stringify({ origins: relatedOrigins }),
    )
    app.get('/.well-known/webauthn', (_request, response) => {
      response.setHeader('Content-Type', 'application/json')
      response.setHeader('Cache-Control', 'public, max-age=300')
      response.setHeader('Access-Control-Allow-Origin', '*')
      response.setHeader('Cross-Origin-Resource-Policy', 'cross-origin')
      response.send(relatedOriginsBody)
    })
  }

  // In production, serve the built web app from the same origin (no CORS, cookies
  // are first-party). The service worker is served with no-cache so updates land.
  const webDir = env.WEB_DIST_DIR?.trim()
  if (webDir && existsSync(webDir)) {
    // Serve the passkey asset-links with an EXACT `application/json` content type
    // (no charset). Play Services' on-device Digital Asset Links validator is
    // stricter than Google's crawler and rejects `application/json; charset=utf-8`
    // with "RP ID cannot be validated", which express.static would otherwise send.
    const assetLinksPath = path.join(webDir, '.well-known', 'assetlinks.json')
    if (existsSync(assetLinksPath)) {
      app.get('/.well-known/assetlinks.json', (_request, response) => {
        response.setHeader('Content-Type', 'application/json')
        response.setHeader('Cache-Control', 'public, max-age=300')
        response.send(readFileSync(assetLinksPath))
      })
    }
    // The privacy policy and terms, prerendered to plain HTML at build time
    // (apps/web/scripts/renderLegalPages.tsx) for crawlers that run no scripts;
    // the app loads over the page as usual. Missing files fall back to the shell.
    for (const name of ['privacy', 'terms']) {
      const legalPage = path.join(webDir, 'legal', `${name}.html`)
      if (existsSync(legalPage)) {
        app.get(`/${name}`, (_request, response) => {
          response.setHeader('Cache-Control', 'no-cache')
          response.sendFile(legalPage)
        })
      }
    }
    // `dotfiles: 'allow'` so /.well-known/assetlinks.json (passkey app linking)
    // is served instead of falling through to the SPA handler.
    // The app's icons are its public face: directories that list Persistent (the
    // Claude and ChatGPT ones) show them from their own sites, which helmet's
    // default `Cross-Origin-Resource-Policy: same-origin` forbids. Icons only; the
    // rest keeps the default. `/favicon.ico` answers with the PNG icon, since the
    // build has no .ico and directories look for one at the origin.
    app.use(
      /^\/(?:icon[\w-]*|maskable-icon[\w-]*|apple-touch-icon)\.(?:png|svg)$/,
      (_request, response, next) => {
        response.setHeader('Cross-Origin-Resource-Policy', 'cross-origin')
        next()
      },
    )
    const faviconPath = path.join(webDir, 'icon-192.png')
    if (existsSync(faviconPath)) {
      app.get('/favicon.ico', (_request, response) => {
        response.setHeader('Cross-Origin-Resource-Policy', 'cross-origin')
        response.setHeader('Cache-Control', 'public, max-age=86400')
        response.type('png').sendFile(faviconPath)
      })
    }
    app.use(express.static(webDir, { index: false, dotfiles: 'allow' }))
    // SPA fallback. Express 5 (path-to-regexp v8) rejects the bare '*' string
    // route, so match with a RegExp and skip API/WS paths.
    app.get(/.*/, (request, response, next) => {
      if (
        request.path.startsWith('/api') ||
        request.path === '/ws' ||
        request.path === '/mcp' ||
        request.path.startsWith('/oauth/')
      )
        return next()
      // A missing file is a 404, not the app shell, so a broken deploy fails visibly.
      if (looksLikeFilePath(request.path)) {
        sendMissingFile(response)
        return
      }

      response.sendFile(path.join(webDir, 'index.html'))
    })
  }

  // Centralized JSON error handler.
  app.use(
    (
      error: unknown,
      request: Request,
      response: Response,
      _next: NextFunction,
    ) => {
      if (error instanceof HttpError) {
        response
          .status(error.statusCode)
          .json(localizedError(error.message, requestLocale(request)))
        return
      }
      // Never the message: it can repeat the data the error was raised with.
      logger.error('unhandled error', describeError(error))
      response
        .status(500)
        .json(localizedError('Internal server error.', requestLocale(request)))
    },
  )

  return app
}
