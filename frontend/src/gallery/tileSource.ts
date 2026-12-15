import type { TileSet } from '../api'

/** One picture as the gallery serves it: the 2048 px preview that shows at once, and the tile
 *  set that sharpens it once the server has cut one (null until then). */
export interface Picture {
  preview: string
  tiles: TileSet | null
}

/** A tile set in the shape OpenSeadragon opens (its "custom tile source"). */
interface PyramidSource {
  width: number
  height: number
  tileSize: number
  minLevel: 0
  maxLevel: number
  getTileUrl(level: number, x: number, y: number): string
}

interface Layer {
  source: { type: 'image'; url: string } | PyramidSource
  /** True for the layers the Labels switch shows and hides. */
  annotated: boolean
}

/** The server counts levels from the full-size picture (0) down to the one that fits a tile;
 *  OpenSeadragon counts the other way, so the level is turned round in the tile address. */
export function pyramidSource(set: TileSet): PyramidSource {
  const maxLevel = set.levels - 1
  return {
    width: set.width,
    height: set.height,
    tileSize: set.tile_size,
    minLevel: 0,
    maxLevel,
    getTileUrl: (level, x, y) =>
      set.url
        .replace('{level}', String(maxLevel - level))
        .replace('{col}', String(x))
        .replace('{row}', String(y)),
  }
}

/** Bottom to top. Each picture's preview lies under its own tiles, so something is on screen
 *  before the first tile arrives and wherever a tile fails; every unlabelled layer lies under
 *  every annotated one, so hiding the annotated layers reveals the picture without labels.
 *  Without `plain` (nobody has asked to see it yet) the annotated layers are the whole stack. */
export function layers(plain: Picture | null, annotated: Picture): Layer[] {
  const stack = (picture: Picture, isAnnotated: boolean): Layer[] => [
    { source: { type: 'image', url: picture.preview }, annotated: isAnnotated },
    ...(picture.tiles ? [{ source: pyramidSource(picture.tiles), annotated: isAnnotated }] : []),
  ]
  return [...(plain ? stack(plain, false) : []), ...stack(annotated, true)]
}

/** The zoom as a share of the picture's own pixels. A large mosaic fitted to a window is a few
 *  per cent, where a whole number would hide most zoom steps; hence the decimal below 10 %. */
export function zoomLabel(share: number): string {
  const percent = share * 100
  return `${percent < 9.95 ? percent.toFixed(1) : Math.round(percent)}%`
}
