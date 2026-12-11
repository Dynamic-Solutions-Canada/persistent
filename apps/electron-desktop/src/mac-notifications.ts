/**
 * macOS notifications through Electron's `Notification`, which posts to the user
 * notification center under the app's bundle identity.
 *
 * macOS decides how long a notification stays on screen (the user's Banners or
 * Alerts style) and puts every button after the first under an Options menu. A
 * notification the user clicks, acts on or closes is gone from the screen, so
 * unless the engine replaced or closed it in answer, it is reported as closed and
 * the engine brings it back. That keeps the "returns until Done" behaviour while
 * the reminder stays live on the server.
 *
 * Each notification object is held until it is closed: Electron drops the
 * events of one that is garbage collected.
 */
import type { NotificationConstructorOptions } from 'electron'
import {
  notificationBody,
  notificationButtons,
} from './notification-content.js'
import type { HostLog, NotificationService } from './platform/host-platform.js'
import type { PresentedAlarm } from './projection.js'

/** The part of Electron's Notification this service uses, so tests can stand in for it. */
export interface NativeNotification {
  on(event: 'click', listener: () => void): unknown
  on(
    event: 'action',
    listener: (event: unknown, index: number) => void,
  ): unknown
  on(event: 'close', listener: () => void): unknown
  on(
    event: 'failed',
    listener: (event: unknown, error: string) => void,
  ): unknown
  show(): void
  close(): void
}

/** Freedesktop "dismissed by the user": anything but 3 tells the engine to restore it. */
const DISMISSED = 2

/**
 * UNErrorCodeNotificationsNotAllowed. The description is localized, but the
 * parenthesised domain and code are not.
 */
const NOT_ALLOWED = /UNErrorDomain error 1\b/

export class MacNotifications implements NotificationService {
  private next = 1
  private live = new Map<number, NativeNotification>()
  private answering = new Set<number>()
  onAction: (id: number, action: string) => void | Promise<void> = () => {}
  onClosed: (id: number, reason: number) => void = () => {}
  /** The notification center does not restart under a running app. */
  onRestart: () => void = () => {}
  onUnavailable: () => void = () => {}
  /** Set by a refused delivery; cleared when notifications are turned on again. */
  private refused = false

  constructor(
    private log: HostLog,
    /** Electron's `new Notification(options)`; injected so the service loads outside Electron. */
    private create: (
      options: NotificationConstructorOptions,
    ) => NativeNotification,
    /** Electron's `Notification.isSupported()`. */
    private supported: () => boolean,
  ) {}

  /** Turning notifications on again is the user's retry after allowing them in System Settings. */
  async connect(): Promise<void> {
    if (!this.supported())
      throw new Error('This Mac cannot show notifications from Persistent')
    this.refused = false
  }

  /** macOS cannot replace a notification in place, so the old one is removed first. */
  async show(
    alarm: PresentedAlarm,
    replaceId: number,
    confirming: boolean,
    audible: boolean,
  ): Promise<number> {
    if (!this.supported())
      throw new Error('This Mac cannot show notifications from Persistent')
    if (this.refused)
      throw new Error('Notifications are turned off for Persistent on this Mac')
    await this.close(replaceId)
    const id = this.next++
    const buttons = notificationButtons(alarm, confirming)
    const notification = this.create({
      title: alarm.title,
      body: notificationBody(alarm, confirming),
      // Alarm reminders loop the app's own sound; a nag plays the system sound once.
      silent: alarm.alarm || !audible,
      actions: buttons.map((button) => ({
        type: 'button' as const,
        text: button.label,
      })),
    })
    notification.on('click', () => this.answered(id, notification, 'default'))
    notification.on('action', (_event, index) => {
      const button = buttons[index]
      if (button) this.answered(id, notification, button.action)
    })
    notification.on('close', () => this.gone(id, notification))
    notification.on('failed', (_event, error) => {
      if (NOT_ALLOWED.test(error)) {
        this.live.delete(id)
        if (this.refused) return
        this.refused = true
        this.log('macOS refused notifications for Persistent')
        this.onUnavailable()
        return
      }
      this.log('A macOS notification could not be shown', error)
      this.gone(id, notification)
    })
    this.live.set(id, notification)
    notification.show()
    return id
  }

  /** Removing a notification the host chose to remove never reports it closed. */
  async close(id: number): Promise<void> {
    const notification = this.live.get(id)
    if (!notification) return
    this.live.delete(id)
    notification.close()
  }

  dispose(): void {
    const all = [...this.live.values()]
    this.live.clear()
    for (const notification of all) notification.close()
  }

  /**
   * Run the action, then report the notification gone unless the engine replaced
   * or closed it while handling the action. Reporting it first would detach the
   * identifier the action is looked up by.
   */
  private answered(
    id: number,
    notification: NativeNotification,
    action: string,
  ): void {
    if (this.live.get(id) !== notification || this.answering.has(id)) return
    this.answering.add(id)
    void Promise.resolve()
      .then(() => this.onAction(id, action))
      .catch((error: unknown) =>
        this.log('A macOS notification action failed', error),
      )
      .finally(() => {
        this.answering.delete(id)
        this.gone(id, notification)
      })
  }

  /** A close event that arrives while an action runs is reported once the action settles. */
  private gone(id: number, notification: NativeNotification): void {
    if (this.live.get(id) !== notification || this.answering.has(id)) return
    this.live.delete(id)
    this.onClosed(id, DISMISSED)
  }
}
