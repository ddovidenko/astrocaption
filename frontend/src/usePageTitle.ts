import { useEffect } from 'react'

/** While `title` is known, the document title reads "`title` · `siteTitle`"; on leaving the
 *  page (or losing the title) it goes back to the site's own. The server writes the same title
 *  into the head it serves crawlers (SPEC § 5.5, § 5.6), so a visitor who navigates in-app and
 *  one who opens the URL see the same tab. */
export function usePageTitle(title: string | null | undefined, siteTitle: string): void {
  useEffect(() => {
    if (!title) return
    document.title = `${title} · ${siteTitle}`
    return () => {
      document.title = siteTitle
    }
  }, [title, siteTitle])
}
