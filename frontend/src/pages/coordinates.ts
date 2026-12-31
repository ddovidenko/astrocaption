/** A site's position as a visitor reads it (#510): decimal degrees with a hemisphere letter,
 *  at most five decimals (what the server sends), no trailing zeros. Zero is north and east. */
export function coordinatesText(latitude: number, longitude: number): string {
  const part = (value: number, positive: string, negative: string) => {
    const size = Number(Math.abs(value).toFixed(5))
    return `${size}° ${value < 0 && size !== 0 ? negative : positive}`
  }
  return `${part(latitude, 'N', 'S')}, ${part(longitude, 'E', 'W')}`
}
