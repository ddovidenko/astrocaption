/** Config's warning that photos carry a telescope or a site its list does not hold (#510):
 *  the list went missing from `config.json` (a restored backup, a mistyped key), and a save
 *  of the list would take the tag off those photos for good. */
export function straysNote(count: number, what: 'telescope' | 'site'): string {
  const who = count === 1 ? '1 photo carries' : `${count} photos carry`
  return `${who} a ${what} that is not in this list. Saving this list takes it off ${count === 1 ? 'that photo' : 'them'}; to keep it, restore the entry in data/config.json first (docs/LOCKOUT.md).`
}
