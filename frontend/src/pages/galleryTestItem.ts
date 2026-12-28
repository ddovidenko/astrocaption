import type { GalleryItem } from '../api'

/** A published gallery item for GalleryCard/GalleryPage tests. It carries no address of its
 *  own (#449): the tests copy it under other ids, and a copied address would name the wrong
 *  image. The app then links by id, as it does for any image whose address it was not told;
 *  a test about addresses gives one. */
export const galleryItem: GalleryItem = {
  id: 'img-1',
  path: '',
  title: 'Orion',
  width: 3000,
  height: 2000,
  created_at: '2026-09-21T18:00:00Z',
  exported_at: '2026-09-22T10:05:00Z',
  thumb_url: '/api/gallery/img-1/files/thumb',
  preview_url: '/api/gallery/img-1/files/preview',
  annotated_preview_url: '/api/gallery/img-1/files/annotated-preview?v=x',
  export_url: '/api/gallery/img-1/files/export?v=x',
  zoom: { annotated: null, plain: null },
  overview: 'none',
}
