// The image processor for a Worker's `images`: Pi's own, its WebAssembly
// imported as a Workers module. It decodes large photos within an object's
// 128 MB, which Photon, the Node hosts' processor, doesn't. Its own entry,
// so a Worker that takes no images doesn't bundle it.
export { createCloudflarePiImages } from '@earendil-works/pi-durable/images/pi-images/cloudflare'
