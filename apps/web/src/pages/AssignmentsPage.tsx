/** Creator-only status of reminders made for someone else. */
import { useTranslation, Trans } from 'react-i18next'
import { tr } from '../localization/i18n.js'
import Button from '@mui/joy/Button'
import Stack from '@mui/joy/Stack'
import Typography from '@mui/joy/Typography'
import Sheet from '@mui/joy/Sheet'
import Chip from '@mui/joy/Chip'
import { Link as RouterLink } from 'react-router-dom'
import {
  useSentAssignments,
  useResendAssignmentInvitation,
  useWithdrawAssignment,
} from '../data/assignments.js'
import type { Assignment } from '@persistent/shared'
import { formatWhen } from '../lib/datetime.js'
import { useSettings } from '../settings/useSettings.js'
import { useAuth } from '../auth/useAuth.js'
import { SectionHeading } from '../components/SectionHeading.js'
import { PullToRefresh } from '../components/PullToRefresh.js'
import { EmptyState } from '@dynamic-solutions-canada/web-app-kit'
import AssignmentIndRoundedIcon from '@mui/icons-material/AssignmentIndRounded'
import AddRoundedIcon from '@mui/icons-material/AddRounded'
import ScheduleRoundedIcon from '@mui/icons-material/ScheduleRounded'

/** A firing remains independently visible, including exactly when it was done. */
function firingLabel(firing: {
  status: string
  acknowledgedAt: string | null
}): string {
  if (firing.status === 'ACKNOWLEDGED') return tr('Done')
  if (firing.status === 'PENDING') return tr('Scheduled')
  if (firing.status === 'SNOOZED') return tr('Snoozed')
  if (firing.status === 'ESCALATED') return tr('Escalated')
  if (firing.status === 'FIRED') return tr('Waiting')
  return firing.status === 'MISSED' ? 'Missed' : 'Past'
}

export function AssignmentsPage() {
  useTranslation()
  const sent = useSentAssignments()
  const resend = useResendAssignmentInvitation()
  const withdraw = useWithdrawAssignment()
  const { timeFormat } = useSettings()
  const { user } = useAuth()

  return (
    <PullToRefresh onRefresh={() => sent.refetch()}>
      <Stack spacing={2}>
        <SectionHeading
          title={tr('Assigned by me')}
          subtitle={tr(
            'See when reminders you made for someone else are handled.',
          )}
        />
        {sent.isLoading && (
          <Typography level="body-sm">{tr('Loading...')}</Typography>
        )}
        {sent.data?.length === 0 && (
          <EmptyState
            icon={<AssignmentIndRoundedIcon />}
            title={tr('empty.assigned.title')}
            description={tr('empty.assigned.description')}
            action={
              <Button
                component={RouterLink}
                to="/reminders/new"
                variant="soft"
                startDecorator={<AddRoundedIcon />}
              >
                {tr('New reminder')}
              </Button>
            }
          />
        )}
        {sent.data?.map((assignment) => (
          <Sheet
            key={assignment.id}
            variant="outlined"
            sx={{ p: 2, borderRadius: 'md' }}
          >
            <Stack spacing={1}>
              <Stack
                direction="row"
                justifyContent="space-between"
                spacing={1}
                alignItems="center"
              >
                <Typography level="title-md">{assignment.title}</Typography>
                <Chip
                  size="sm"
                  variant="soft"
                  color={assignment.state === 'DECLINED' ? 'danger' : 'neutral'}
                >
                  {assignmentStateLabel(assignment.state)}
                </Chip>
              </Stack>
              <Typography level="body-sm">
                <Trans
                  i18nKey={'For <v0/>'}
                  components={{ v0: <>{assignment.recipientEmail}</> }}
                />
              </Typography>
              {assignment.lastCompletedAt && (
                <Typography level="body-sm">
                  <Trans
                    i18nKey={'Last completed <v0/>'}
                    components={{
                      v0: (
                        <>
                          {formatWhen(
                            assignment.lastCompletedAt,
                            timeFormat,
                            user?.timeZone,
                          )}
                        </>
                      ),
                    }}
                  />
                </Typography>
              )}
              {assignment.declinedAt && (
                <Typography level="body-sm">
                  <Trans
                    i18nKey={'Declined <v0/>'}
                    components={{
                      v0: (
                        <>
                          {formatWhen(
                            assignment.declinedAt,
                            timeFormat,
                            user?.timeZone,
                          )}
                        </>
                      ),
                    }}
                  />
                </Typography>
              )}
              {(assignment.state === 'PENDING' ||
                assignment.state === 'REQUESTED') && (
                <Stack direction="row" spacing={1}>
                  {assignment.state === 'PENDING' && (
                    <Button
                      size="sm"
                      variant="outlined"
                      loading={resend.isPending}
                      onClick={() => resend.mutate(assignment.id)}
                    >
                      {tr('Resend invitation')}
                    </Button>
                  )}
                  {/* Nothing exists for them until they answer, so the sender
                      can still take it back. */}
                  <Button
                    size="sm"
                    variant="plain"
                    color="danger"
                    loading={
                      withdraw.isPending && withdraw.variables === assignment.id
                    }
                    onClick={() => withdraw.mutate(assignment.id)}
                  >
                    {tr('Withdraw')}
                  </Button>
                </Stack>
              )}
              {assignment.state === 'ACTIVE' &&
                assignment.recentFirings.length === 0 && (
                  <EmptyState
                    compact
                    icon={<ScheduleRoundedIcon />}
                    title={tr('empty.firings.title')}
                    description={tr('empty.firings.description')}
                  />
                )}
              {assignment.state === 'ACTIVE' &&
                assignment.recentFirings.length > 0 && (
                  <Stack spacing={0.5}>
                    <Typography level="title-sm">
                      {tr('Recent firings')}
                    </Typography>
                    {assignment.recentFirings.map((firing) => (
                      <Typography key={firing.id} level="body-sm">
                        {formatWhen(
                          firing.scheduledFor,
                          timeFormat,
                          user?.timeZone,
                        )}
                        :{' '}
                        {firing.acknowledgedAt
                          ? // The completion time in parentheses, not after a
                            // preposition: formatWhen's relative days ("Today,
                            // 1:07 PM") read wrongly after "at", "um" or "à".
                            tr('{{status}} ({{when}})', {
                              status: firingLabel(firing),
                              when: formatWhen(
                                firing.acknowledgedAt,
                                timeFormat,
                                user?.timeZone,
                              ),
                            })
                          : firingLabel(firing)}
                      </Typography>
                    ))}
                  </Stack>
                )}
            </Stack>
          </Sheet>
        ))}
      </Stack>
    </PullToRefresh>
  )
}

/** The creator's label for where an assignment stands. */
function assignmentStateLabel(state: Assignment['state']): string {
  switch (state) {
    case 'PENDING':
      return tr('Invitation pending')
    case 'REQUESTED':
      return tr('Awaiting response')
    case 'DECLINED':
      return tr('Declined')
    default:
      return tr('Assigned')
  }
}
