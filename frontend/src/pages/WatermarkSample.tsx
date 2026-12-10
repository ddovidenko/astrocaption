import { useEffect, useState } from 'react'
import { api, ApiError, type WatermarkCorner } from '../api'

/** How long the typing has to pause before the sample is asked for. */
export const SAMPLE_DELAY_MS = 400

const SAMPLE_FAILED = 'The sample could not be made. The setting can still be saved.'

/** The watermark as it will look (SPEC § 5.5, #303): the server stamps the text in the fields,
 *  saved or not, onto the newest published picture and sends the result, so this is the real
 *  mark and not an imitation of it. Asked for once the typing pauses. */
export default function WatermarkSample({ text, corner }: { text: string; corner: WatermarkCorner }) {
  const wanted = text.trim()
  const [sample, setSample] = useState<{ of: string; url: string | null; error: string | null } | null>(null)

  useEffect(() => {
    if (!wanted) return
    let cancelled = false
    let url: string | null = null
    const of = `${corner} ${wanted}`
    const timer = window.setTimeout(() => {
      api
        .watermarkSample(wanted, corner)
        .then((picture) => {
          if (cancelled) return
          url = URL.createObjectURL(picture)
          setSample({ of, url, error: null })
        })
        .catch((err: unknown) => {
          // The server's sentence when it has one (a text it refuses); else plain words.
          if (!cancelled) setSample({ of, url: null, error: err instanceof ApiError ? err.message : SAMPLE_FAILED })
        })
    }, SAMPLE_DELAY_MS)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
      if (url) URL.revokeObjectURL(url) // the picture on screen is already drawn
    }
  }, [wanted, corner])

  if (!wanted) return <p className="field-note watermark-sample">Enter a text to see the mark.</p>
  return (
    <div className="watermark-sample">
      {/* The last sample stays while the next is made: no flicker between keystrokes. */}
      {sample?.url && <img src={sample.url} alt="The watermark on a sample picture" />}
      {sample?.error && <p className="field-note">{sample.error}</p>}
    </div>
  )
}
