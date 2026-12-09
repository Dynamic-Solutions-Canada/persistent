/**
 * Server-render entry for the public legal pages, bundled by
 * scripts/renderLegalPages.ts. Returns each page's static markup, rendered from
 * the same components the app shows.
 */
import { renderToStaticMarkup } from 'react-dom/server'
import { PrivacyPage } from '../src/pages/PrivacyPage.tsx'
import { TermsPage } from '../src/pages/TermsPage.tsx'

/** Static markup of each legal page, keyed by the file name it is served as. */
export function renderLegalPages(): Record<'privacy' | 'terms', string> {
  return {
    privacy: renderToStaticMarkup(<PrivacyPage />),
    terms: renderToStaticMarkup(<TermsPage />),
  }
}
