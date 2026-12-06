/**
 * The OAuth consent page (`/oauth/authorize`): an app such as Home Assistant asks
 * to use the signed-in account, and the user allows or cancels. Signed out, the
 * app shows sign-in at this same URL first, so the request survives sign-in.
 *
 * The query is checked by the server before anything is shown; an invalid request
 * is reported here and never redirected, because its redirect is untrusted.
 *
 * App.tsx renders it alone, outside the app shell: it is a decision about another
 * app, so no navigation, promotions or startup sync sit around it.
 * See docs/home-assistant-integration.md.
 */
import { useTranslation } from 'react-i18next'
import { useMemo } from 'react'
import { useLocation } from 'react-router-dom'
import { useMutation, useQuery } from '@tanstack/react-query'
import Alert from '@mui/joy/Alert'
import Button from '@mui/joy/Button'
import Card from '@mui/joy/Card'
import List from '@mui/joy/List'
import ListItem from '@mui/joy/ListItem'
import ListItemDecorator from '@mui/joy/ListItemDecorator'
import Stack from '@mui/joy/Stack'
import Typography from '@mui/joy/Typography'
import CheckRoundedIcon from '@mui/icons-material/CheckRounded'
import type { OAuthApproveInput, OAuthClientInfo } from '@persistent/shared'
import { tr } from '../localization/i18n.js'
import { extractErrorMessage } from '../localization/errorMessage.js'
import { ApiError, apiFetch } from '../lib/apiClient.js'
import { useAuth } from '../auth/useAuth.js'
import { SectionHeading } from '../components/SectionHeading.js'

/** Where OAuth clients send the browser to ask for access (docs/home-assistant-integration.md). */
export const OAUTH_AUTHORIZE_PATH = '/oauth/authorize'

/** The authorize request as the client sent it, in RFC 6749 parameter names. */
function readRequest(search: string) {
  const params = new URLSearchParams(search)
  return {
    responseType: params.get('response_type') ?? '',
    clientId: params.get('client_id') ?? '',
    redirectUri: params.get('redirect_uri') ?? '',
    scope: params.get('scope') ?? undefined,
    state: params.get('state') ?? undefined,
    codeChallenge: params.get('code_challenge') ?? '',
    codeChallengeMethod: params.get('code_challenge_method') ?? '',
  }
}

/** Send the browser back to the client with `access_denied`, as RFC 6749 section 4.1.2.1 asks. */
function denyUrl(redirectUri: string, state: string | undefined): string {
  const url = new URL(redirectUri)
  url.searchParams.set('error', 'access_denied')
  if (state !== undefined) url.searchParams.set('state', state)
  return url.toString()
}

export function OAuthAuthorizePage() {
  useTranslation()
  const { user } = useAuth()
  const location = useLocation()
  const request = useMemo(() => readRequest(location.search), [location.search])

  // Ask the server who is asking; it validates the client, redirect and PKCE method.
  const client = useQuery({
    queryKey: ['oauth-client', location.search],
    // An invalid request is an answer (null), not a failure, so it shows this
    // page's own message rather than the app's "couldn't load" toast.
    queryFn: async (): Promise<OAuthClientInfo | null> => {
      const query = new URLSearchParams({
        client_id: request.clientId,
        redirect_uri: request.redirectUri,
        code_challenge_method: request.codeChallengeMethod,
        ...(request.scope ? { scope: request.scope } : {}),
      })
      try {
        return await apiFetch<OAuthClientInfo>(`/api/oauth/client?${query}`)
      } catch (error) {
        if (error instanceof ApiError && error.status === 400) return null
        throw error
      }
    },
    enabled: request.responseType === 'code',
    retry: false,
  })

  const allow = useMutation({
    mutationFn: async () => {
      const body: OAuthApproveInput = {
        clientId: request.clientId,
        redirectUri: request.redirectUri,
        scope: request.scope,
        state: request.state,
        codeChallenge: request.codeChallenge,
        codeChallengeMethod: 'S256',
      }
      const result = await apiFetch<{ redirectUrl: string }>(
        '/api/oauth/authorize',
        { method: 'POST', body: JSON.stringify(body) },
      )
      window.location.assign(result.redirectUrl)
    },
  })

  const invalid = request.responseType !== 'code' || client.data === null

  return (
    <Stack spacing={1.5}>
      {client.isError && (
        <Alert color="danger">
          {extractErrorMessage(
            client.error,
            tr("Couldn't connect. Try again."),
          )}
        </Alert>
      )}
      <SectionHeading
        title={
          client.data
            ? tr('Connect {{v0}}?', { v0: client.data.name })
            : tr('Connect an app')
        }
        subtitle={
          user ? tr('Signed in as {{v0}}', { v0: user.email }) : undefined
        }
      />

      {invalid && (
        <Alert color="danger">
          {tr(
            "This connection request isn't valid. Start again from the app you were connecting.",
          )}
        </Alert>
      )}

      {client.data && (
        <Card variant="outlined">
          <Stack spacing={1.5}>
            <Typography level="body-sm">
              {tr('{{v0}} will be able to:', { v0: client.data.name })}
            </Typography>
            <List size="sm">
              {[
                tr('See your reminders, including ones shared with you'),
                tr('Know when a reminder fires, is done or is snoozed'),
                tr('Create reminders'),
                tr('Mark reminders done and snooze them'),
              ].map((line) => (
                <ListItem key={line}>
                  <ListItemDecorator>
                    <CheckRoundedIcon color="success" />
                  </ListItemDecorator>
                  {line}
                </ListItem>
              ))}
            </List>
            <Typography level="body-xs" sx={{ color: 'text.tertiary' }}>
              {tr(
                "It can't change your account, sign-in or sharing. You can disconnect it at any time in Settings.",
              )}
            </Typography>
            {allow.isError && (
              <Alert color="danger">
                {extractErrorMessage(
                  allow.error,
                  tr("Couldn't connect. Try again."),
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
                onClick={() =>
                  window.location.assign(
                    denyUrl(request.redirectUri, request.state),
                  )
                }
              >
                {tr('Cancel')}
              </Button>
              <Button loading={allow.isPending} onClick={() => allow.mutate()}>
                {tr('Allow')}
              </Button>
            </Stack>
          </Stack>
        </Card>
      )}
    </Stack>
  )
}
