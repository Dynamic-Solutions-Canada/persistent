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
import { RemindersPage } from './pages/RemindersPage.js'
import { UpcomingPage } from './pages/UpcomingPage.js'
import { NotesPage } from './pages/NotesPage.js'
import { SearchPage } from './pages/SearchPage.js'
import { ReminderDialogLink } from './components/ReminderDialogLink.js'
import { AssignmentsPage } from './pages/AssignmentsPage.js'
import { HistoryPage } from './pages/HistoryPage.js'
import { SettingsPage } from './pages/SettingsPage.js'
import { PromotedAppsPage } from './pages/PromotedAppsPage.js'
import { ReminderSettingsPage } from './pages/settings/ReminderSettingsPage.js'
import { AppearanceSettingsPage } from './pages/settings/AppearanceSettingsPage.js'
import { DeviceSettingsPage } from './pages/settings/DeviceSettingsPage.js'
import { AccountPage } from './pages/settings/AccountPage.js'
import { AboutPage } from './pages/settings/AboutPage.js'
import {
  SETTINGS_PAGE,
  SHARED_WITH_ME_PATH,
} from './pages/settings/settingsRoutes.js'
import { AdminPage } from './pages/admin/AdminPage.js'
import { ReceivedSharesPage } from './pages/ReceivedSharesPage.js'
import { HelpPage } from './pages/HelpPage.js'
import { PrivacyPage } from './pages/PrivacyPage.js'
import { ThirdPartyNoticesPage } from './pages/ThirdPartyNoticesPage.js'
import { DeleteAccountPage } from './pages/DeleteAccountPage.js'
import { DirectBuildMigrationNotice } from './native/DirectBuildMigrationNotice.js'
import { SessionMoveNotice } from './auth/SessionMoveNotice.js'
import { useSessionMove } from './auth/useSessionMove.js'
import { PermissionOnboarding } from './native/permissions/PermissionOnboarding.js'
import { DesktopNotificationSnooze } from './native/DesktopNotificationSnooze.js'
import { DesktopWidgetSync } from './native/DesktopWidgetSync.js'
import { clearWidgetSnapshot } from './native/desktopBridge.js'
import { registerNavHandler } from './native/navTo.js'
import { useNativeBack } from './native/useNativeBack.js'
import { useScrollReset } from './lib/useScrollReset.js'
import { ConnectPage } from './pages/ConnectPage.js'
import { DesktopSignInPage } from './pages/DesktopSignInPage.js'
import { TermsPage } from './pages/TermsPage.js'
import { OAuthRelayPage } from './pages/OAuthRelayPage.js'

export function App() {
  useTranslation()
  const { user, loading, error, refreshSession } = useAuth()
  const navigate = useNavigate()
  const location = useLocation()
  // Moves this page to the public address when the server asks (auth/sessionMove.ts).
  const moveNoticeTarget = useSessionMove(
    loading || error ? null : Boolean(user),
  )
  const moveNotice = moveNoticeTarget ? (
    <SessionMoveNotice target={moveNoticeTarget} />
  ) : null

  // Let native code (notification taps) drive navigation.
  useEffect(() => registerNavHandler((path) => navigate(path)), [navigate])
  // Android Back follows the screen hierarchy instead of browser history.
  useNativeBack()
  // A new screen starts at the top; Back keeps where you were.
  useScrollReset()

  useEffect(() => {
    if (!loading && !user) clearWidgetSnapshot()
  }, [loading, user])

  // `/oauth/...` belongs to the server; the app only renders here when an older
  // service worker served it the app shell (OAuthRelayPage explains).
  if (location.pathname.startsWith('/oauth/')) return <OAuthRelayPage />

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

  // Google Play fetches the listing's privacy-policy and account-deletion URLs,
  // and AI assistant directories the terms, without a session, so they must resolve signed out; hence routing them ahead
  // of the gate as well as inside the app shell below.
  if (!user) {
    return (
      <>
        {moveNotice}
        <Routes>
          <Route path="/privacy" element={<PrivacyPage />} />
          <Route path="/terms" element={<TermsPage />} />
          <Route path="/delete-account" element={<DeleteAccountPage />} />
          <Route
            path="/third-party-notices"
            element={<ThirdPartyNoticesPage />}
          />
          <Route
            path="/connect/:id"
            element={
              <SignInPage
                intro={tr(
                  'Sign in to connect an AI assistant to your reminders.',
                )}
              />
            }
          />
          <Route
            path="/desktop-sign-in"
            element={<SignInPage intro={tr('desktop-sign-in.intro')} />}
          />
          <Route path="*" element={<SignInPage />} />
        </Routes>
      </>
    )
  }

  // An AI assistant's consent screen stands alone: no app shell, startup data or
  // onboarding between the person and the decision they came here to make.
  if (location.pathname.startsWith('/connect/')) {
    return (
      <Routes>
        <Route path="/connect/:id" element={<ConnectPage />} />
      </Routes>
    )
  }

  // Likewise for a desktop app signing in through this browser.
  if (location.pathname === '/desktop-sign-in') return <DesktopSignInPage />

  return (
    <StartupDataGate key={user.id}>
      <AppLayout>
        <ReminderDialogProvider>
          <DirectBuildMigrationNotice />
          {moveNotice}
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
            <Route
              path={SETTINGS_PAGE.reminders}
              element={<ReminderSettingsPage />}
            />
            <Route
              path={SETTINGS_PAGE.appearance}
              element={<AppearanceSettingsPage />}
            />
            <Route
              path={SETTINGS_PAGE.device}
              element={<DeviceSettingsPage />}
            />
            <Route path={SETTINGS_PAGE.account} element={<AccountPage />} />
            <Route path={SETTINGS_PAGE.apps} element={<PromotedAppsPage />} />
            <Route path={SETTINGS_PAGE.about} element={<AboutPage />} />
            <Route path="/admin" element={<AdminPage />} />
            <Route
              path={SHARED_WITH_ME_PATH}
              element={<ReceivedSharesPage />}
            />
            <Route path="/help" element={<HelpPage />} />
            <Route path="/privacy" element={<PrivacyPage />} />
            <Route path="/terms" element={<TermsPage />} />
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
