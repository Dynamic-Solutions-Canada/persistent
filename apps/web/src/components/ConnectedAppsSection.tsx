/**
 * Settings > Account section listing the AI assistants connected to this account
 * (Claude, Gemini, ChatGPT and other MCP clients), with Disconnect, and the
 * address to give an assistant to connect one. Same row shape as
 * `PasskeysSection`. See docs/agent-access-architecture.md.
 */
import { useTranslation } from 'react-i18next'
import { tr } from '../localization/i18n.js'
import Stack from '@mui/joy/Stack'
import Box from '@mui/joy/Box'
import Typography from '@mui/joy/Typography'
import IconButton from '@mui/joy/IconButton'
import Alert from '@mui/joy/Alert'
import Avatar from '@mui/joy/Avatar'
import LinkOffRoundedIcon from '@mui/icons-material/LinkOffRounded'
import SmartToyRoundedIcon from '@mui/icons-material/SmartToyRounded'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { ConnectedAppList } from '@persistent/shared'
import { extractErrorMessage } from '../localization/errorMessage.js'
import { apiFetch } from '../lib/apiClient.js'
import { formatDate } from '../lib/datetime.js'
import { queryKeys } from '../lib/queryClient.js'
import { userTextSx } from './userTextSx.js'
import { useToast } from './ToastProvider.js'

export function ConnectedAppsSection() {
  useTranslation()
  const queryClient = useQueryClient()
  const toast = useToast()
  const connected = useQuery({
    queryKey: queryKeys.connectedApps,
    queryFn: () => apiFetch<ConnectedAppList>('/api/oauth/grants'),
  })

  const disconnect = useMutation({
    mutationFn: (id: string) =>
      apiFetch(`/api/oauth/grants/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      }),
    onSuccess: async () => {
      toast(tr('Assistant disconnected'), 'neutral')
      await queryClient.invalidateQueries({ queryKey: queryKeys.connectedApps })
    },
    onError: (err) =>
      toast(
        extractErrorMessage(err, tr("Couldn't disconnect the assistant.")),
        'danger',
      ),
  })

  const apps = connected.data?.apps ?? []

  return (
    <Stack spacing={1.5}>
      <Typography level="title-sm">{tr('AI assistants')}</Typography>
      <Typography level="body-sm">
        {tr(
          'Let an AI assistant such as Claude, Gemini or ChatGPT read and manage your reminders. Add Persistent in the assistant with this address, then sign in and allow it:',
        )}
      </Typography>
      {connected.data && (
        <Typography
          level="body-sm"
          sx={{ fontFamily: 'code', ...userTextSx }}
          data-testid="mcp-url"
        >
          {connected.data.mcpUrl}
        </Typography>
      )}

      {apps.length > 0 && (
        <Stack spacing={1.25} sx={{ mt: 0.5 }}>
          {apps.map((app) => {
            const details = [
              tr('Connected {{v0}}', { v0: formatDate(app.createdAt) }),
              app.lastUsedAt
                ? tr('last used {{v0}}', { v0: formatDate(app.lastUsedAt) })
                : tr('never used'),
            ]
            return (
              <Stack
                key={app.id}
                direction="row"
                alignItems="center"
                spacing={1.25}
              >
                <Avatar size="sm" variant="soft" color="primary">
                  <SmartToyRoundedIcon />
                </Avatar>
                <Box sx={{ flex: 1, minWidth: 0 }}>
                  <Typography level="body-sm" noWrap>
                    {app.clientName}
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
                    disconnect.isPending && disconnect.variables === app.id
                  }
                  onClick={() => disconnect.mutate(app.id)}
                  aria-label={tr('Disconnect {{v0}}', { v0: app.clientName })}
                  title={tr('Disconnect {{v0}}', { v0: app.clientName })}
                >
                  <LinkOffRoundedIcon />
                </IconButton>
              </Stack>
            )
          })}
        </Stack>
      )}

      {connected.isError && (
        <Alert color="danger">
          {tr("Couldn't load connected assistants.")}
        </Alert>
      )}
    </Stack>
  )
}
