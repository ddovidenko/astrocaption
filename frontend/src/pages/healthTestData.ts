import type { HealthOut } from '../api'

/** The health response of a set-up site with the owner signed in and the gallery on, for the
 *  page tests; `over` changes what a test is about. One copy, so a new field is added once. */
export const healthFixture = (over: Partial<HealthOut> = {}): HealthOut => ({
  status: 'ok',
  version: '0.5.0',
  site_title: 'Sky',
  site_description: '',
  setup_required: false,
  authenticated: true,
  config_error: null,
  locked: [],
  public_gallery_enabled: true,
  ...over,
})
