import type { Ref } from 'react'

/** A filter chip: pressed state, does not take focus when clicked (so the editor's canvas shortcuts stay
 *  alive while the Objects tab's chips are clicked; harmless on a list page). */
export default function Chip({
  pressed,
  onClick,
  title,
  className,
  children,
  ref,
}: {
  pressed: boolean
  onClick: () => void
  title?: string
  /** A class beside `chip`, for a chip that is drawn its own way. */
  className?: string
  children: string
  ref?: Ref<HTMLButtonElement>
}) {
  return (
    <button ref={ref} type="button" className={className ? `chip ${className}` : 'chip'} aria-pressed={pressed} title={title} onMouseDown={(e) => e.preventDefault()} onClick={onClick}>
      {children}
    </button>
  )
}
