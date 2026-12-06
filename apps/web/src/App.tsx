/**
 * Top-level routing. Unauthenticated users see the sign-in screen; everyone else
 * gets the app shell (reminders list, editor, settings).
 */
import { useTranslation } from 'react-i18next'
import { tr } from './localization/i18n.js'
import { useEffect } from 'react'
import {
  Routes,
  Route,
  Navigate,
  useLocation,
  useNavigate,
} from 'react-router-dom'
import Box from '@mui/joy/Box'
import Stack from '@mui/joy/Stack'
import Typography from '@mui/joy/Typography'
import Button from '@mui/joy/Button'
import { AppLoading } from './components/AppLoading.js'
import { StartupDataGate } from './components/StartupDataGate.js'
import { AnnouncementDialog } from './components/AnnouncementDialog.js'
import { useAuth } from './auth/useAuth.js'
import { AppLayout } from './components/AppLayout.js'
import { ReminderDialogProvider } from './components/ReminderDialogs.js'
import { SignInPage } from './pages/SignInPage.js'
import { ACCOUNT_PAGE_PATH, AccountPage } from './pages/AccountPage.js'
import {
  OAUTH_AUTHORIZE_PATH,
  OAuthAuthorizePage,
} from './pages/OAuthAuthorizePage.js'
import { RemindersPage } from './pages/RemindersPage.js'
import { UpcomingPage } from './pages/UpcomingPage.js'
import { NotesPage } from './pages/NotesPage.js'
import { SearchPage } from './pages/SearchPage.js'
import { ReminderDialogLink } from './components/ReminderDialogLink.js'
import { AssignmentsPage } from './pages/AssignmentsPage.js'
import { HistoryPage } from './pages/HistoryPage.js'
import { SettingsPage } from './pages/SettingsPage.js'
import { PromotedAppsPage } from './pages/PromotedAppsPage.js'
import { AdminPage } from './pages/admin/AdminPage.js'
import { ReceivedSharesPage } from './pages/ReceivedSharesPage.js'
import { HelpPage } from './pages/HelpPage.js'
import { PrivacyPage } from './pages/PrivacyPage.js'
import { ThirdPartyNoticesPage } from './pages/ThirdPartyNoticesPage.js'
import { DeleteAccountPage } from './pages/DeleteAccountPage.js'
import { DirectBuildMigrationNotice } from './native/DirectBuildMigrationNotice.js'
import { PermissionOnboarding } from './native/permissions/PermissionOnboarding.js'
import { DesktopNotificationSnooze } from './native/DesktopNotificationSnooze.js'
import { DesktopWidgetSync } from './native/DesktopWidgetSync.js'
import { clearWidgetSnapshot } from './native/desktopBridge.js'
import { registerNavHandler } from './native/navTo.js'
import { useNativeBack } from './native/useNativeBack.js'
import { useScrollReset } from './lib/useScrollReset.js'

export function App() {
  useTranslation()
  const { user, loading, error, refreshSession } = useAuth()
  const navigate = useNavigate()
  const location = useLocation()

  // Let native code (notification taps) drive navigation.
  useEffect(() => registerNavHandler((path) => navigate(path)), [navigate])
  // Android Back follows the screen hierarchy instead of browser history.
  useNativeBack()
  // A new screen starts at the top; Back keeps where you were.
  useScrollReset()

  useEffect(() => {
    if (!loading && !user) clearWidgetSnapshot()
  }, [loading, user])

  if (loading) return <AppLoading />
  if (error) {
    return (
      <Stack spacing={2} sx={{ p: 3 }}>
        <Typography>{tr('Could not check your session.')}</Typography>
        <Button
          variant="soft"
          onClick={() => {
            void refreshSession().catch(() => {})
          }}
        >
          {tr('Retry')}
        </Button>
      </Stack>
    )
  }

  // Google Play fetches the listing's privacy-policy and account-deletion URLs
  // without a session, so both must resolve signed out — hence routing them ahead
  // of the gate as well as inside the app shell below.
  if (!user) {
    return (
      <Routes>
        <Route path="/privacy" element={<PrivacyPage />} />
        <Route path="/delete-account" element={<DeleteAccountPage />} />
        <Route
          path="/third-party-notices"
          element={<ThirdPartyNoticesPage />}
        />
        <Route path="*" element={<SignInPage />} />
      </Routes>
    )
  }

  // The OAuth consent page stands alone: a decision about another app, with no
  // navigation, promotions or startup sync around it (pages/OAuthAuthorizePage.tsx).
  if (location.pathname === OAUTH_AUTHORIZE_PATH) {
    return (
      <Box sx={{ maxWidth: 480, mx: 'auto', px: 2, py: 4 }}>
        <OAuthAuthorizePage />
      </Box>
    )
  }

  return (
    <StartupDataGate key={user.id}>
      <AppLayout>
        <ReminderDialogProvider>
          <DirectBuildMigrationNotice />
          <PermissionOnboarding />
          <DesktopWidgetSync />
          <DesktopNotificationSnooze />
          <AnnouncementDialog />
          <Routes>
            <Route path="/" element={<RemindersPage />} />
            <Route path="/upcoming" element={<UpcomingPage />} />
            {/* Routed unconditionally even though its tab is hidden without notes: a saved
              note lands here, and a link to it must not fall through to Current. */}
            <Route path="/notes" element={<NotesPage />} />
            <Route path="/search" element={<SearchPage />} />
            <Route
              path="/reminders/new"
              element={<ReminderDialogLink kind="new" />}
            />
            <Route
              path="/reminders/:id"
              element={<ReminderDialogLink kind="view" />}
            />
            {/* Older links to a shared reminder: one view serves both. */}
            <Route
              path="/shared/:id"
              element={<ReminderDialogLink kind="view" />}
            />
            <Route path="/assigned" element={<AssignmentsPage />} />
            <Route
              path="/reminders/:id/edit"
              element={<ReminderDialogLink kind="edit" />}
            />
            <Route path="/history" element={<HistoryPage />} />
            <Route path="/settings" element={<SettingsPage />} />
            <Route path="/settings/apps" element={<PromotedAppsPage />} />
            <Route path="/admin" element={<AdminPage />} />
            <Route path="/settings/shared" element={<ReceivedSharesPage />} />
            <Route path={ACCOUNT_PAGE_PATH} element={<AccountPage />} />
            <Route path="/help" element={<HelpPage />} />
            <Route path="/privacy" element={<PrivacyPage />} />
            <Route path="/delete-account" element={<DeleteAccountPage />} />
            <Route
              path="/third-party-notices"
              element={<ThirdPartyNoticesPage />}
            />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </ReminderDialogProvider>
      </AppLayout>
    </StartupDataGate>
  )
}
