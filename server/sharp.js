import sharp from 'sharp';

// On Windows, cached libvips operations can retain memory mappings even
// with zero cached file handles. Release originals and previews after use
// so the Recycle Bin can move a photo immediately after indexing.
if (process.platform === 'win32') sharp.cache(false);

export default sharp;
