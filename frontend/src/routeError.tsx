import { useRouteError } from 'react-router'

/** The data router catches a route's render error and would draw its own error screen, with
 *  the error's text on it. Thrown again from here it reaches the app's `ErrorBoundary`, which
 *  answers in plain words and keeps the text for the console (#336). */
export function RethrowRouteError(): never {
  throw useRouteError()
}
