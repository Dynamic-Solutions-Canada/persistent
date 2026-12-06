/**
 * Account settings section listing apps connected through OAuth (Home Assistant),
 * with a way to disconnect each. Disconnecting revokes the app's access at once.
 * See docs/home-assistant-integration.md.
 */
import { useTranslation } from 'react-i18next'
import Alert from '@mui/joy/Alert'
import Avatar from '@mui/joy/Avatar'
import Box from '@mui/joy/Box'
import IconButton from '@mui/joy/IconButton'
import Stack from '@mui/joy/Stack'
import Typography from '@mui/joy/Typography'
import LinkOffRoundedIcon from '@mui/icons-material/LinkOffRounded'
import HubRoundedIcon from '@mui/icons-material/HubRounded'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { OAuthGrantInfo } from '@persistent/shared'
import { tr } from '../localization/i18n.js'
import { extractErrorMessage } from '../localization/errorMessage.js'
import { apiFetch } from '../lib/apiClient.js'
import { formatDate } from '../lib/datetime.js'
import { useToast } from './ToastProvider.js'

const CONNECTED_APPS_KEY = ['connected-apps'] as const

export function ConnectedAppsSection() {
  useTranslation()
  const queryClient = useQueryClient()
  const toast = useToast()
  const grants = useQuery({
    queryKey: CONNECTED_APPS_KEY,
    queryFn: () => apiFetch<{ grants: OAuthGrantInfo[] }>('/api/oauth/grants'),
  })

  const disconnect = useMutation({
    mutationFn: (id: string) =>
      apiFetch(`/api/oauth/grants/${id}`, { method: 'DELETE' }),
    onSuccess: async () => {
      toast(tr('App disconnected'), 'neutral')
      await queryClient.invalidateQueries({ queryKey: CONNECTED_APPS_KEY })
    },
    onError: (err) =>
      toast(
        extractErrorMessage(err, tr("Couldn't disconnect the app.")),
        'danger',
      ),
  })

  const list = grants.data?.grants ?? []

  return (
    <Stack spacing={1.5}>
      <Typography level="title-sm">{tr('Connected apps')}</Typography>
      <Typography level="body-sm">
        {list.length > 0
          ? tr('Apps you allowed to use your reminders.')
          : tr(
              'No apps are connected. Set up Persistent in Home Assistant to connect it.',
            )}
      </Typography>

      {list.length > 0 && (
        <Stack spacing={1.25} sx={{ mt: 0.5 }}>
          {list.map((grant) => {
            const details = [
              tr('Connected {{v0}}', { v0: formatDate(grant.createdAt) }),
              grant.lastUsedAt
                ? tr('last used {{v0}}', { v0: formatDate(grant.lastUsedAt) })
                : tr('never used'),
            ]
            return (
              <Stack
                key={grant.id}
                direction="row"
                alignItems="center"
                spacing={1.25}
              >
                <Avatar size="sm" variant="soft" color="primary">
                  <HubRoundedIcon />
                </Avatar>
                <Box sx={{ flex: 1, minWidth: 0 }}>
                  <Typography level="body-sm" noWrap>
                    {grant.clientName}
                  </Typography>
                  <Typography
                    level="body-xs"
                    sx={{ color: 'text.tertiary' }}
                    noWrap
                  >
                    {details.join(' · ')}
                  </Typography>
                </Box>
                <IconButton
                  size="sm"
                  variant="plain"
                  color="danger"
                  loading={
                    disconnect.isPending && disconnect.variables === grant.id
                  }
                  onClick={() => disconnect.mutate(grant.id)}
                  aria-label={tr('Disconnect {{v0}}', { v0: grant.clientName })}
                  title={tr('Disconnect {{v0}}', { v0: grant.clientName })}
                >
                  <LinkOffRoundedIcon />
                </IconButton>
              </Stack>
            )
          })}
        </Stack>
      )}

      {grants.isError && (
        <Alert color="danger">{tr("Couldn't load connected apps.")}</Alert>
      )}
    </Stack>
  )
}
