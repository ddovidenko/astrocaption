import { dayLabel } from '../day'

/** The day a photo's card names (#535): the day it was taken when its file says, else the day
 *  it was uploaded, and which of the two in a word. The From/To filters select on this day. */
export default function PhotoDay({
  photo,
  className,
}: {
  photo: { created_at: string; taken_on?: string | null }
  className?: string
}) {
  const stamp = photo.taken_on ?? photo.created_at
  return (
    <time className={className} dateTime={stamp}>
      {photo.taken_on ? 'taken' : 'uploaded'} {dayLabel(stamp)}
    </time>
  )
}
