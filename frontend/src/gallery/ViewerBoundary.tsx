import { Component, type ErrorInfo, type ReactNode } from 'react'

interface Props {
  children: ReactNode
  /** Told once, so the page can put away the controls that have nothing to act on. */
  onFail(): void
}

/** Around the lazily loaded viewer. Its chunk can fail to arrive (the visitor went offline, or
 *  an upgrade replaced the file while the gallery was open), and without this the app's last-
 *  resort boundary would replace the whole page with the browser's error text. Here the page
 *  keeps the picture it already shows and says what to do; the detail goes to the console. */
export class ViewerBoundary extends Component<Props, { failed: boolean }> {
  state = { failed: false }

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true }
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('The gallery viewer did not load:', error, info.componentStack)
    this.props.onFail()
  }

  render(): ReactNode {
    if (!this.state.failed) return this.props.children
    return (
      <p className="viewer-failed" role="alert">
        The zoom viewer could not be loaded.{' '}
        <button type="button" className="secondary" onClick={() => window.location.reload()}>
          Reload
        </button>
      </p>
    )
  }
}
