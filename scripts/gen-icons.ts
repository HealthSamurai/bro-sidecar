// Generate simple placeholder PNG icons for the extension
// These are minimal 1-color PNGs — replace with proper icons later

function createPNG(size: number): Buffer {
  // Create a simple PNG with a colored square
  // Using raw PNG format: signature + IHDR + IDAT + IEND

  const width = size;
  const height = size;

  // PNG signature
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  // IHDR chunk
  const ihdr = Buffer.alloc(25);
  ihdr.writeUInt32BE(13, 0); // length
  ihdr.write("IHDR", 4);
  ihdr.writeUInt32BE(width, 8);
  ihdr.writeUInt32BE(height, 12);
  ihdr[16] = 8; // bit depth
  ihdr[17] = 2; // color type: RGB
  ihdr[18] = 0; // compression
  ihdr[19] = 0; // filter
  ihdr[20] = 0; // interlace

  // Calculate CRC for IHDR
  const ihdrCrc = crc32(ihdr.subarray(4, 21));
  ihdr.writeUInt32BE(ihdrCrc, 21);

  // Raw image data: filter byte + RGB pixels per row
  const rawData = Buffer.alloc(height * (1 + width * 3));
  for (let y = 0; y < height; y++) {
    const rowOffset = y * (1 + width * 3);
    rawData[rowOffset] = 0; // no filter
    for (let x = 0; x < width; x++) {
      const px = rowOffset + 1 + x * 3;
      // Create a simple icon: blue circle on dark background
      const cx = width / 2;
      const cy = height / 2;
      const r = width * 0.4;
      const dist = Math.sqrt((x - cx) ** 2 + (y - cy) ** 2);
      if (dist < r) {
        rawData[px] = 66;      // R
        rawData[px + 1] = 133; // G
        rawData[px + 2] = 244; // B - Google blue
      } else {
        rawData[px] = 32;
        rawData[px + 1] = 32;
        rawData[px + 2] = 32;
      }
    }
  }

  // Compress with zlib (deflate)
  const compressed = Bun.deflateSync(rawData);

  // IDAT chunk
  const idat = Buffer.alloc(compressed.length + 12);
  idat.writeUInt32BE(compressed.length, 0);
  idat.write("IDAT", 4);
  Buffer.from(compressed).copy(idat, 8);
  const idatCrc = crc32(idat.subarray(4, 8 + compressed.length));
  idat.writeUInt32BE(idatCrc, 8 + compressed.length);

  // IEND chunk
  const iend = Buffer.from([0, 0, 0, 0, 73, 69, 78, 68, 0xAE, 0x42, 0x60, 0x82]);

  return Buffer.concat([signature, ihdr, idat, iend]);
}

// CRC32 for PNG chunks
function crc32(data: Buffer): number {
  let crc = 0xFFFFFFFF;
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) {
      c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c;
  }
  for (let i = 0; i < data.length; i++) {
    crc = table[(crc ^ data[i]) & 0xFF] ^ (crc >>> 8);
  }
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

for (const size of [16, 48, 128]) {
  const png = createPNG(size);
  await Bun.write(`extension/icons/icon${size}.png`, png);
  console.log(`Generated icon${size}.png (${png.length} bytes)`);
}
