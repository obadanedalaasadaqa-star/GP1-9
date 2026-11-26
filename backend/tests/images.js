// Test images built in code (B8): never a file from a camera or a real account.
// Only the magic bytes matter to the server; the fake AI never decodes them.
const JPEG_HEAD = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00]);
const JPEG_END = Buffer.from([0xff, 0xd9]);
const PNG_HEAD = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const makeJpeg = (marker = 'IMG-MARKER') => Buffer.concat([JPEG_HEAD, Buffer.from(marker), JPEG_END]);
const makePng = (marker = 'IMG-MARKER') => Buffer.concat([PNG_HEAD, Buffer.from(marker)]);
// A JPEG of exactly [bytes] bytes.
const bigJpeg = (bytes) => Buffer.concat([JPEG_HEAD, Buffer.alloc(bytes - JPEG_HEAD.length - 2), JPEG_END]);

module.exports = { makeJpeg, makePng, bigJpeg };
