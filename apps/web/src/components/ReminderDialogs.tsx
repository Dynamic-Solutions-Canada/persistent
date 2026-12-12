/** In-app reminder reading and editing dialogs, independent of page routes. */
import { useTranslation } from 'react-i18next'
import { tr } from '../localization/i18n.js'
import type { Occurrence } from '@persistent/shared'
import { PastOccurrenceDetail } from './PastOccurrenceDetail.js'
import {
  readingDialogInset,
  readingDialogPadding,
} from '../lib/readingDialogInset.js'
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { useNavigate } from 'react-router-dom'
import ModalDialog from '@mui/joy/ModalDialog'
import Box from '@mui/joy/Box'
import Button from '@mui/joy/Button'
import Stack from '@mui/joy/Stack'
import ShareIcon from '@mui/icons-material/Share'
import EditIcon from '@mui/icons-material/Edit'
import { BackAwareModal } from './BackAwareModal.js'
import { ReminderSharing } from './ReminderSharing.js'
import { useReminders } from '../data/reminders.js'
import { useReceivedShares } from '../data/shares.js'
import { ReminderDetailPage } from '../pages/ReminderDetailPage.js'
import { ReminderEditorPage } from '../pages/reminder-editor/ReminderEditorPage.js'
import { ShareCountChip } from './ShareCountChip.js'
import { useFocusedFieldInView } from '../lib/focusedField.js'
import { releaseLinkedReminder } from '../lib/linkedReminder.js'
import {
  ReminderDialogContext,
  type ReminderDialogActions,
} from './reminderDialogContext.js'

type DialogState =
  | { kind: 'view' | 'edit'; id: string; occurrence?: Occurrence }
  | { kind: 'new'; note?: boolean }
  | null

export function ReminderDialogProvider({ children }: { children: ReactNode }) {
  useTranslation()
  const navigate = useNavigate()
  const [dialog, setDialog] = useState<DialogState>(null)
  const [closing, setClosing] = useState(false)
  const [shareOpen, setShareOpen] = useState(false)
  const reminders = useReminders()
  const received = useReceivedShares()
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const editorClose = useRef<(() => void) | null>(null)
  const scrollBody = useRef<HTMLDivElement | null>(null)
  // The editor pins its actions to the bottom of this body; keep a focused field
  // above them and above the on-screen keyboard.
  useFocusedFieldInView(scrollBody, dialog !== null)

  useEffect(
    () => () => {
      if (closeTimer.current) clearTimeout(closeTimer.current)
      releaseLinkedReminder()
    },
    [],
  )

  /** Keep the content mounted until its exit animation has finished. */
  const close = () => {
    releaseLinkedReminder()
    if (closeTimer.current) clearTimeout(closeTimer.current)
    setClosing(true)
    closeTimer.current = setTimeout(() => {
      setDialog(null)
      setClosing(false)
      closeTimer.current = null
    }, 180)
  }

  const show = useCallback((next: DialogState) => {
    releaseLinkedReminder()
    if (closeTimer.current) clearTimeout(closeTimer.current)
    closeTimer.current = null
    setClosing(false)
    setDialog(next)
  }, [])
  const requestClose = () => {
    if (dialog?.kind === 'edit' || dialog?.kind === 'new')
      editorClose.current?.()
    else close()
  }
  const registerClose = (handler: () => void) => {
    editorClose.current = handler
  }
  const actions: ReminderDialogActions = useMemo(
    () => ({
      view: (id, occurrence) => show({ kind: 'view', id, occurrence }),
      edit: (id) => show({ kind: 'edit', id }),
      create: () => show({ kind: 'new' }),
      createNote: () => show({ kind: 'new', note: true }),
    }),
    [show],
  )
  const viewedId = dialog?.kind === 'view' ? dialog.id : null
  const ownerReminder = reminders.data?.find(
    (reminder) => reminder.id === viewedId,
  )
  const receivedReminder = received.data?.find(
    (reminder) => reminder.id === viewedId,
  )
  const viewedIsNote =
    ownerReminder?.schedule.kind === 'never' ||
    Boolean(receivedReminder?.isNote)
  const canEdit = Boolean(
    ownerReminder || receivedReminder?.permission === 'EDIT',
  )
  const sharingCount =
    (ownerReminder?.shareCount ?? 0) + (ownerReminder?.invitationCount ?? 0)

  return (
    <ReminderDialogContext.Provider value={actions}>
      {children}
      <BackAwareModal open={dialog !== null} onClose={requestClose}>
        <ModalDialog
          layout="center"
          sx={{
            width: 'min(620px, calc(100vw - 24px))',
            // A share of the modal root, which the theme insets from the system bars.
            maxHeight: 'min(92%, 900px)',
            overflow: 'hidden',
            p: readingDialogPadding,
            animation: closing
              ? 'reminderDialogExit 180ms ease-in forwards'
              : 'reminderDialogEnter 220ms ease-out',
            pointerEvents: closing ? 'none' : 'auto',
            // Joy's centered layout owns `transform: translate(-50%, -50%)`.
            // Opacity leaves the dialog at that position throughout the animation.
            '@keyframes reminderDialogEnter': {
              from: { opacity: 0 },
              to: { opacity: 1 },
            },
            '@keyframes reminderDialogExit': {
              from: { opacity: 1 },
              to: { opacity: 0 },
            },
            '@media (prefers-reduced-motion: reduce)': {
              animation: 'none',
            },
          }}
        >
          {/* Scroll clipping needs a small gutter for card shadows at every edge.
              Negative margin preserves alignment with the dialog heading/footer.
              The reading view instead insets its contents, Snooze and Done
              included, and leaves space above the footer, so Edit/Share/Close sit
              visibly outside the reminder and Done is not mistaken for "close". */}
          <Box
            ref={scrollBody}
            sx={{
              minHeight: 0,
              overflowY: 'auto',
              p: 0.5,
              m: -0.5,
              // The reading view's scroll area spans the dialog's full width (its
              // padding moves inside), so checklist handles that hang past the
              // contents stay visible; the contents keep their inset position.
              ...(dialog?.kind === 'view'
                ? {
                    mx: {
                      xs: -readingDialogPadding.xs,
                      sm: -readingDialogPadding.sm,
                    },
                    px: {
                      xs: readingDialogPadding.xs + readingDialogInset.xs,
                      sm: readingDialogPadding.sm + readingDialogInset.sm,
                    },
                    pb: 2.5,
                  }
                : {}),
            }}
          >
            {dialog?.kind === 'view' && dialog.occurrence && (
              <PastOccurrenceDetail
                occurrence={dialog.occurrence}
                onUndone={close}
              />
            )}
            {dialog?.kind === 'view' && !dialog.occurrence && (
              <ReminderDetailPage
                reminderId={dialog.id}
                onClose={close}
                onEdit={() =>
                  setDialog({
                    kind: 'edit',
                    id: dialog.id,
                    occurrence: dialog.occurrence,
                  })
                }
              />
            )}
            {dialog?.kind === 'edit' && (
              <ReminderEditorPage
                key={dialog.id}
                reminderId={dialog.id}
                onClose={() =>
                  setDialog({
                    kind: 'view',
                    id: dialog.id,
                    occurrence: dialog.occurrence,
                  })
                }
                onFinished={close}
                registerClose={registerClose}
              />
            )}
            {dialog?.kind === 'new' && (
              <ReminderEditorPage
                key={dialog.note ? 'new-note' : 'new'}
                variant={dialog.note ? 'note' : 'reminder'}
                onClose={close}
                onFinished={(destination) => {
                  close()
                  navigate(destination)
                }}
                registerClose={registerClose}
              />
            )}
          </Box>
          {dialog?.kind === 'view' && (
            <Box
              sx={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 1,
                flexShrink: 0,
                pt: 1.5,
                borderTop: '1px solid',
                borderColor: 'divider',
              }}
            >
              <Stack direction="row" spacing={0.5}>
                {canEdit && (
                  <Button
                    variant="outlined"
                    size="sm"
                    startDecorator={<EditIcon />}
                    onClick={() =>
                      setDialog({
                        kind: 'edit',
                        id: dialog.id,
                        occurrence: dialog.occurrence,
                      })
                    }
                  >
                    {tr('Edit')}
                  </Button>
                )}
                {(ownerReminder || receivedReminder) && (
                  <Button
                    variant="plain"
                    size="sm"
                    startDecorator={<ShareIcon />}
                    endDecorator={
                      sharingCount > 0 ? (
                        <ShareCountChip count={sharingCount} />
                      ) : undefined
                    }
                    onClick={() => setShareOpen(true)}
                  >
                    {tr('Share')}
                  </Button>
                )}
              </Stack>
              <Button variant="outlined" color="neutral" onClick={close}>
                {tr('Close')}
              </Button>
            </Box>
          )}
        </ModalDialog>
      </BackAwareModal>
      <ReminderSharing
        open={shareOpen}
        onClose={() => setShareOpen(false)}
        reminderId={viewedId ?? undefined}
        onLeave={close}
        subject={viewedIsNote ? 'note' : 'reminder'}
      />
    </ReminderDialogContext.Provider>
  )
}
