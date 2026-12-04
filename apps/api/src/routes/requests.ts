/**
 * The recipient's side of share and assignment requests: list what has been
 * offered to this account, and accept or decline it. Every query is scoped to the
 * authenticated user; the logic lives in lib/share-requests.ts.
 */
import { Router } from 'express'
import { requestKindSchema } from '@persistent/shared'
import { requireUser, requireUserId } from '../lib/auth-middleware.js'
import { notFound } from '../lib/http-error.js'
import {
  acceptAssignmentRequest,
  acceptShareRequest,
  declineAssignmentRequest,
  declineShareRequest,
  listIncomingRequests,
} from '../lib/share-requests.js'

export const requestsRouter = Router()
requestsRouter.use(requireUser)

requestsRouter.get('/', async (request, response) => {
  const userId = requireUserId(request)
  response.json({ requests: await listIncomingRequests(userId) })
})

requestsRouter.post('/:kind/:id/:answer', async (request, response) => {
  const userId = requireUserId(request)
  const kind = requestKindSchema.safeParse(request.params.kind)
  const answer = request.params.answer
  if (!kind.success || (answer !== 'accept' && answer !== 'decline')) {
    throw notFound('Request not found.')
  }

  const id = request.params.id
  if (kind.data === 'share') {
    if (answer === 'accept') await acceptShareRequest(userId, id)
    else await declineShareRequest(userId, id)
  } else {
    if (answer === 'accept') await acceptAssignmentRequest(userId, id)
    else await declineAssignmentRequest(userId, id)
  }
  response.json({ ok: true })
})
