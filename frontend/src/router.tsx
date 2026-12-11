import type { RouteObject } from 'react-router'
import App from './App'
import { RethrowRouteError } from './routeError'

/** One catch-all route around the app, whose own `<Routes>` still decide the page. The data
 *  router is here for what only it offers: `useBlocker`, which the config page uses to ask
 *  before a navigation drops unsaved changes (#348). */
export const appRoutes: RouteObject[] = [{ path: '*', element: <App />, ErrorBoundary: RethrowRouteError }]
