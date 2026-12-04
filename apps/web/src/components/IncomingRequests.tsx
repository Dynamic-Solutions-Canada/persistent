/**
 * Shares and assignments someone has offered this account, waiting for an answer
 * (#35). Nothing is granted until Accept: the reminder does not appear anywhere
 * else and never alerts. Shown at the top of Current, where a push about the
 * request lands, and in Shared with me. Renders nothing when there are none.
 */
import { useTranslation } from 'react-i18next'
import { tr } from '../localization/i18n.js'
import Stack from '@mui/joy/Stack'
import Card from '@mui/joy/Card'
import Button from '@mui/joy/Button'
import Typography from '@mui/joy/Typography'
import type { IncomingRequest } from '@persistent/shared'
import { useAnswerRequest, useIncomingRequests } from '../data/requests.js'
import { SectionHeading } from './SectionHeading.js'
import {
  TITLE_TEXT_INSET,
  TITLE_TYPE_ICON_SIZE,
  TypeIcon,
} from './ReminderIcons.js'

export function IncomingRequests() {
  useTranslation()
  const requests = useIncomingRequests()
  if (!requests.data || requests.data.length === 0) return null
  return (
    <Stack spacing={1.5}>
      <SectionHeading title={tr('Requests')} />
      {requests.data.map((request) => (
        <RequestCard key={`${request.kind}:${request.id}`} request={request} />
      ))}
    </Stack>
  )
}

/** One request: what it is, who sent it, and the two answers. */
function RequestCard({ request }: { request: IncomingRequest }) {
  const answer = useAnswerRequest()
  // Both buttons wait on whichever answer is in flight, so a second tap cannot
  // send the opposite answer before the first lands.
  const busy = answer.isPending
  const answering = answer.variables?.answer

  return (
    <Card variant="outlined" color="primary" size="sm">
      <Stack direction="row" spacing={1} alignItems="flex-start">
        <TypeIcon
          type={request.type}
          note={request.note}
          size={TITLE_TYPE_ICON_SIZE}
        />
        <Typography level="title-sm" sx={{ flex: 1, minWidth: 0 }}>
          {request.title}
        </Typography>
      </Stack>
      {/* Lines up with the title's text, not its icon, like the list cards. */}
      <Typography level="body-sm" sx={{ pl: `${TITLE_TEXT_INSET}px` }}>
        {request.kind === 'assignment'
          ? tr('{{v0}} wants to assign you this reminder', {
              v0: request.fromName,
            })
          : request.note
            ? tr('{{v0}} wants to share this note with you', {
                v0: request.fromName,
              })
            : tr('{{v0}} wants to share this reminder with you', {
                v0: request.fromName,
              })}
      </Typography>
      <Stack direction="row" spacing={1} justifyContent="flex-end">
        <Button
          variant="plain"
          color="neutral"
          size="sm"
          disabled={busy}
          loading={busy && answering === 'decline'}
          onClick={() => answer.mutate({ request, answer: 'decline' })}
        >
          {tr('Decline')}
        </Button>
        {/* Soft, not solid: no control may outrank Done (ui-conventions.md). */}
        <Button
          variant="soft"
          color="primary"
          size="sm"
          disabled={busy}
          loading={busy && answering === 'accept'}
          onClick={() => answer.mutate({ request, answer: 'accept' })}
        >
          {tr('Accept')}
        </Button>
      </Stack>
    </Card>
  )
}
