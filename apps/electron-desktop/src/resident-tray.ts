/**
 * The tray or menu-bar icon: its menu (on any click on Linux, on a secondary click
 * on macOS), the text beside it, and recreating Electron's tray adapter when a
 * desktop watcher returns after lock or shell restart.
 */
import { Tray, nativeImage, type Menu, type Rectangle } from 'electron'
import { activationAnchor } from './window-placement.js'

export class ResidentTray {
  private tray: Tray
  private available = false
  private disposed = false
  private checking = false
  private monitor: ReturnType<typeof setInterval> | undefined
  private title = ''

  /**
   * `trayService` reports whether the desktop's tray service is present. Pass it
   * only where the tray can vanish and return (Linux StatusNotifier); the tray is
   * then re-registered when the service comes back.
   */
  constructor(
    private icon: string,
    private size: number,
    private menu: Menu,
    private activate: (bounds?: Rectangle) => void,
    private log: (message: string, error?: unknown) => void,
    private trayService?: () => Promise<boolean>,
    /** Open the menu only on a secondary click (macOS), leaving the primary click to `activate`. */
    private menuOnSecondaryClick = false,
  ) {
    this.tray = this.create()
    if (!trayService) return
    this.monitor = setInterval(() => {
      void this.check()
    }, 10_000)
    void this.check()
  }

  private create(): Tray {
    const tray = new Tray(
      nativeImage
        .createFromPath(this.icon)
        .resize({ width: this.size, height: this.size }),
    )
    tray.setToolTip('Persistent')
    if (this.title) tray.setTitle(this.title)
    if (this.menuOnSecondaryClick)
      tray.on('right-click', () => tray.popUpContextMenu(this.menu))
    else tray.setContextMenu(this.menu)
    tray.on('click', (event, bounds, position) => {
      // Control-click is the Mac's secondary click.
      if (this.menuOnSecondaryClick && event.ctrlKey) {
        tray.popUpContextMenu(this.menu)
        return
      }
      this.activate(activationAnchor(bounds, position))
    })
    return tray
  }

  /** A startup while locked can select Electron's XEmbed fallback. Recreate when StatusNotifier returns. */
  private async check(): Promise<void> {
    if (this.checking || this.disposed || !this.trayService) return
    this.checking = true
    try {
      const available = await this.trayService()
      if (this.disposed) return
      if (available && !this.available) {
        this.tray.destroy()
        this.tray = this.create()
        this.log('Desktop tray service available; tray registration refreshed')
      }
      this.available = available
    } catch (error) {
      this.log('Tray recovery check failed', error)
    } finally {
      this.checking = false
    }
  }

  /** Replace only menu wording; tray identity, activation and positioning stay intact. */
  setMenu(menu: Menu): void {
    this.menu = menu
    if (!this.menuOnSecondaryClick) this.tray.setContextMenu(menu)
  }

  /** Text beside the icon (macOS menu bar); empty removes it. */
  setTitle(title: string): void {
    this.title = title
    this.tray.setTitle(title)
  }

  getBounds(): Rectangle {
    return this.tray.getBounds()
  }

  destroy(): void {
    this.disposed = true
    if (this.monitor) clearInterval(this.monitor)
    this.tray.destroy()
  }
}
