import { useEffect, useRef, useState } from 'react'
import { api, ApiError, type WatermarkCorner, type WatermarkSize } from '../api'

/** How long the typing has to pause before the sample is asked for. */
export const SAMPLE_DELAY_MS = 400

const SAMPLE_FAILED = 'The sample could not be made. The setting can still be saved.'

/** The watermark as it will look (SPEC § 5.5, #303): the server stamps the text in the fields,
 *  saved or not, onto the newest published picture and sends the result, so this is the real
 *  mark and not an imitation of it. Asked for once the typing pauses. */
export default function WatermarkSample({
  text,
  corner,
  font,
  size = 'medium',
  opacity = 70,
}: {
  text: string
  corner: WatermarkCorner
  font: string
  /** The mark's size and its opacity in percent (#344); what every mark has unless set. */
  size?: WatermarkSize
  opacity?: number
}) {
  const wanted = text.trim()
  const [sample, setSample] = useState<{ of: string; url: string | null; error: string | null } | null>(null)

  // The address of the picture on screen. It is let go of when the next one takes its place
  // and when the panel goes, never before: a text cleared and typed again shows the last
  // sample until the new one arrives.
  const held = useRef<string | null>(null)
  useEffect(
    () => () => {
      if (held.current) URL.revokeObjectURL(held.current)
    },
    [],
  )

  useEffect(() => {
    if (!wanted) return
    let cancelled = false
    const of = `${corner} ${font} ${size} ${opacity} ${wanted}`
    const timer = window.setTimeout(() => {
      api
        .watermarkSample(wanted, corner, font, size, opacity)
        .then((picture) => {
          if (cancelled) return
          const previous = held.current
          held.current = URL.createObjectURL(picture)
          setSample({ of, url: held.current, error: null })
          if (previous) URL.revokeObjectURL(previous)
        })
        .catch((err: unknown) => {
          // The server's sentence when it has one (a text it refuses); else plain words.
          if (!cancelled) setSample({ of, url: null, error: err instanceof ApiError ? err.message : SAMPLE_FAILED })
        })
    }, SAMPLE_DELAY_MS)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [wanted, corner, font, size, opacity])

  if (!wanted) return <p className="field-note watermark-sample">Enter a text to see the mark.</p>
  return (
    <div className="watermark-sample">
      {/* The last sample stays while the next is made: no flicker between keystrokes. */}
      {sample?.url && <img src={sample.url} alt="The watermark on a sample picture" />}
      {sample?.error && <p className="field-note">{sample.error}</p>}
    </div>
  )
}
