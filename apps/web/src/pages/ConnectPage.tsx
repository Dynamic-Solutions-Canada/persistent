/**
 * `/connect/:id`: the consent screen an AI assistant sends the browser to when it
 * asks for access to this account (docs/agent-access-architecture.md). It shows
 * which assistant is asking, where the approval goes back to, and what it will be
 * able to do, then Allow or Deny.
 *
 * The page only ever holds the request id. The server keeps the redirect URI,
 * state and PKCE challenge, and answers Allow or Deny with the URL to leave for,
 * so nothing here can be pointed somewhere else. Signed out, App.tsx shows the
 * normal sign-in with a line saying why, and this page follows on success.
 */
import { useState } from 'react'
import { useParams } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { useMutation, useQuery } from '@tanstack/react-query'
import Box from '@mui/joy/Box'
import Sheet from '@mui/joy/Sheet'
import Stack from '@mui/joy/Stack'
import Typography from '@mui/joy/Typography'
import Button from '@mui/joy/Button'
import Alert from '@mui/joy/Alert'
import List from '@mui/joy/List'
import ListItem from '@mui/joy/ListItem'
import ListItemDecorator from '@mui/joy/ListItemDecorator'
import CheckRoundedIcon from '@mui/icons-material/CheckRounded'
import BlockRoundedIcon from '@mui/icons-material/BlockRounded'
import type { ConsentDecision, ConsentRequest } from '@persistent/shared'
import { tr } from '../localization/i18n.js'
import { extractErrorMessage } from '../localization/errorMessage.js'
import { apiFetch } from '../lib/apiClient.js'
import { useAuth } from '../auth/useAuth.js'
import { BrandMark } from '../components/BrandMark.js'
import { SectionHeading } from '../components/SectionHeading.js'
import { userTextSx } from '../components/userTextSx.js'

/** Whether a host is this computer (a command-line or desktop assistant). */
function isLoopback(host: string): boolean {
  const name = host.replace(/:\d+$/, '')
  return name === 'localhost' || name === '127.0.0.1' || name === '[::1]'
}

/** Leave for the assistant. A full navigation: the target is another site. */
function leaveFor(url: string): void {
  window.location.assign(url)
}

export function ConnectPage() {
  useTranslation()
  const { id = '' } = useParams<{ id: string }>()
  const { user } = useAuth()
  const [finished, setFinished] = useState<'allowed' | 'denied' | null>(null)

  const request = useQuery({
    queryKey: ['oauth-request', id],
    queryFn: () =>
      apiFetch<ConsentRequest>(`/api/oauth/requests/${encodeURIComponent(id)}`),
    retry: false,
    // A consent decision is a one-off; never refetch it behind the user's back.
    staleTime: Infinity,
  })

  const decide = useMutation({
    mutationFn: (decision: 'approve' | 'deny') =>
      apiFetch<ConsentDecision>(
        `/api/oauth/requests/${encodeURIComponent(id)}/${decision}`,
        { method: 'POST' },
      ),
    onSuccess: (result, decision) => {
      setFinished(decision === 'approve' ? 'allowed' : 'denied')
      leaveFor(result.redirectTo)
    },
  })

  const consent = request.data

  return (
    <Box
      sx={{
        minHeight: '100dvh',
        display: 'grid',
        gridTemplateColumns: 'minmax(0, 1fr)',
        placeItems: 'center',
        p: 2,
      }}
    >
      <Sheet
        variant="outlined"
        sx={{
          p: 3,
          borderRadius: 'lg',
          width: '100%',
          minWidth: 0,
          maxWidth: 440,
        }}
      >
        <Stack spacing={2}>
          <BrandMark size={48} />

          {request.isPending && (
            <Typography level="body-sm">{tr('Loading…')}</Typography>
          )}

          {request.isError && (
            <Alert color="warning">
              {extractErrorMessage(
                request.error,
                tr(
                  'This connection request has expired. Start connecting again from your assistant.',
                ),
              )}
            </Alert>
          )}

          {consent && finished && (
            <SectionHeading
              title={
                finished === 'allowed'
                  ? tr('{{v0}} is connected', { v0: consent.clientName })
                  : tr('Not connected')
              }
              subtitle={tr(
                'You can close this page and return to your assistant.',
              )}
            />
          )}

          {consent && !finished && (
            <>
              <SectionHeading
                title={tr('Connect {{v0}} to Persistent?', {
                  v0: consent.clientName,
                })}
                subtitle={
                  user
                    ? tr('Signed in as {{v0}}', { v0: user.email })
                    : undefined
                }
              />
              <Typography level="body-sm" sx={userTextSx}>
                {isLoopback(consent.redirectHost)
                  ? tr(
                      'The approval goes to an app on this computer ({{v0}}). Allow only if you just started connecting from an assistant here.',
                      { v0: consent.redirectHost },
                    )
                  : tr(
                      'The approval goes to {{v0}}. Allow only if you just started connecting from that assistant.',
                      { v0: consent.redirectHost },
                    )}
              </Typography>

              <Box>
                <Typography level="title-sm">
                  {tr('It will be able to')}
                </Typography>
                <List size="sm">
                  <ListItem>
                    <ListItemDecorator>
                      <CheckRoundedIcon color="success" />
                    </ListItemDecorator>
                    {tr(
                      'See your reminders, notes and history, including ones shared with you',
                    )}
                  </ListItem>
                  {consent.scopes.includes('reminders:write') && (
                    <ListItem>
                      <ListItemDecorator>
                        <CheckRoundedIcon color="success" />
                      </ListItemDecorator>
                      {tr(
                        'Create, change, snooze, complete and delete your reminders',
                      )}
                    </ListItem>
                  )}
                  {consent.scopes.includes('reminders:write') && (
                    <ListItem>
                      <ListItemDecorator>
                        <CheckRoundedIcon color="success" />
                      </ListItemDecorator>
                      {tr(
                        'Change, snooze and complete reminders you share with other people or that are assigned to you. Others see those changes, and deleting a reminder you own removes it for everyone.',
                      )}
                    </ListItem>
                  )}
                </List>
                <Typography level="title-sm" sx={{ mt: 1 }}>
                  {tr('It will not be able to')}
                </Typography>
                <List size="sm">
                  <ListItem>
                    <ListItemDecorator>
                      <BlockRoundedIcon />
                    </ListItemDecorator>
                    {tr(
                      'Share reminders, invite or remove people, email anyone, or change your account',
                    )}
                  </ListItem>
                </List>
              </Box>

              <Typography level="body-xs" sx={{ color: 'text.tertiary' }}>
                {tr(
                  'What it reads is then also held by the assistant’s provider. You can disconnect it at any time in Settings > Account.',
                )}
              </Typography>

              {decide.isError && (
                <Alert color="danger">
                  {extractErrorMessage(
                    decide.error,
                    tr("Couldn't complete the connection."),
                  )}
                </Alert>
              )}

              <Stack
                direction="row"
                spacing={1}
                justifyContent="flex-end"
                flexWrap="wrap"
                useFlexGap
              >
                <Button
                  variant="plain"
                  color="neutral"
                  disabled={decide.isPending}
                  onClick={() => decide.mutate('deny')}
                >
                  {tr('Deny')}
                </Button>
                <Button
                  loading={decide.isPending && decide.variables === 'approve'}
                  disabled={decide.isPending}
                  onClick={() => decide.mutate('approve')}
                >
                  {tr('Allow')}
                </Button>
              </Stack>
            </>
          )}
        </Stack>
      </Sheet>
    </Box>
  )
}
