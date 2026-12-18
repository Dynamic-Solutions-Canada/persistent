/**
 * `/desktop-sign-in`: where a desktop app sends the system browser to sign in
 * (docs/auth-architecture.md, "Desktop apps: signing in through the browser"). Signed out,
 * App.tsx shows the normal sign-in first; signed in, the user confirms the account here.
 *
 * Approving leaves for the app's listener on this computer with a one-time code. The server
 * builds that address, and the app sends the browser back to `?result=done`.
 */
import { useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { useLocation } from 'react-router-dom'
import { useMutation } from '@tanstack/react-query'
import Alert from '@mui/joy/Alert'
import Box from '@mui/joy/Box'
import Button from '@mui/joy/Button'
import Sheet from '@mui/joy/Sheet'
import Stack from '@mui/joy/Stack'
import Typography from '@mui/joy/Typography'
import {
  browserSignInRequestSchema,
  type BrowserSignInApproval,
  type BrowserSignInRequest,
} from '@persistent/shared'
import { tr } from '../localization/i18n.js'
import { extractErrorMessage } from '../localization/errorMessage.js'
import { apiFetch } from '../lib/apiClient.js'
import { useAuth } from '../auth/useAuth.js'
import { BrandMark } from '../components/BrandMark.js'
import { SectionHeading } from '../components/SectionHeading.js'

export function DesktopSignInPage() {
  useTranslation()
  const query = new URLSearchParams(useLocation().search)
  const request = browserSignInRequestSchema.safeParse(
    Object.fromEntries(query),
  )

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
          {query.get('result') === 'done' ? (
            <SectionHeading
              title={tr('desktop-sign-in.done-title')}
              subtitle={tr('desktop-sign-in.done')}
            />
          ) : request.success ? (
            <ApproveSignIn request={request.data} />
          ) : (
            <Alert color="warning">{tr('desktop-sign-in.invalid-link')}</Alert>
          )}
        </Stack>
      </Sheet>
    </Box>
  )
}

/** Name the account and hand it to the app, or switch to another one first. */
function ApproveSignIn({ request }: { request: BrowserSignInRequest }) {
  const { user, logout } = useAuth()
  const approve = useMutation({
    mutationFn: () =>
      apiFetch<BrowserSignInApproval>('/api/auth/desktop/approve', {
        method: 'POST',
        body: JSON.stringify(request),
      }),
    // A full navigation: the target is the app's listener, not this site.
    onSuccess: ({ redirectTo }) => window.location.assign(redirectTo),
  })

  // Back from a failed return to the app can restore this page as it was left, with its
  // buttons busy; offer them again.
  const { reset } = approve
  useEffect(() => {
    const restored = (event: PageTransitionEvent) => {
      if (event.persisted) reset()
    }
    window.addEventListener('pageshow', restored)
    return () => window.removeEventListener('pageshow', restored)
  }, [reset])

  return (
    <>
      <SectionHeading
        title={tr('desktop-sign-in.title')}
        subtitle={
          user ? tr('Signed in as {{v0}}', { v0: user.email }) : undefined
        }
      />
      <Typography level="body-sm">
        {tr('desktop-sign-in.explanation')}
      </Typography>

      {approve.isError && (
        <Alert color="danger">
          {extractErrorMessage(approve.error, tr('desktop-sign-in.failed'))}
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
          disabled={approve.isPending || approve.isSuccess}
          onClick={() => void logout()}
        >
          {tr('desktop-sign-in.other-account')}
        </Button>
        <Button
          loading={approve.isPending || approve.isSuccess}
          onClick={() => approve.mutate()}
        >
          {tr('Continue')}
        </Button>
      </Stack>
    </>
  )
}
