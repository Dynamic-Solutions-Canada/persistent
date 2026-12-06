/**
 * Express request augmentation: `userId` is populated by attachUser middleware
 * from the session cookie (null when anonymous), or under `/api/integration`
 * by requireIntegrationToken from a bearer token, which also sets `oauthGrantId`.
 */
import 'express'

declare global {
  namespace Express {
    interface Request {
      userId: string | null
      oauthGrantId?: string
    }
  }
}

export {}
