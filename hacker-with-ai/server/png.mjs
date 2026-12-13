// 依存なしの最小 PNG エンコーダ（RGB・8bit・無圧縮 zlib）。
// Workers でも Node でも同じコードで動くよう、標準の圧縮ライブラリには頼らない。
// 画像は小さく（数十ピクセル四方）、無圧縮でも数KBで済む。

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function adler32(bytes) {
  let a = 1;
  let b = 0;
  for (const byte of bytes) {
    a = (a + byte) % 65521;
    b = (b + a) % 65521;
  }
  return ((b << 16) | a) >>> 0;
}

function chunk(type, data) {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

// pixels: [[r,g,b], ...] を行優先（左上から右へ、次の行へ）で width*height 個。
export function encodePng(width, height, pixels) {
  if (pixels.length !== width * height) {
    throw new Error(`pixel count mismatch: ${pixels.length} !== ${width}*${height}`);
  }
  // 各行の先頭にフィルタ種別 0（なし）を置く生データ。
  const raw = new Uint8Array(height * (1 + width * 3));
  let o = 0;
  for (let y = 0; y < height; y++) {
    raw[o++] = 0;
    for (let x = 0; x < width; x++) {
      const px = pixels[y * width + x];
      raw[o++] = px[0] & 0xff;
      raw[o++] = px[1] & 0xff;
      raw[o++] = px[2] & 0xff;
    }
  }
  // zlib ストリーム：ヘッダ 0x78 0x01（無圧縮）＋ stored ブロック（最大65535バイトずつ）＋ Adler-32。
  const blocks = [];
  for (let i = 0; i < raw.length; i += 65535) {
    const part = raw.subarray(i, Math.min(i + 65535, raw.length));
    const head = new Uint8Array(5);
    head[0] = i + part.length >= raw.length ? 1 : 0; // BFINAL、BTYPE=00
    head[1] = part.length & 0xff;
    head[2] = (part.length >> 8) & 0xff;
    const nlen = ~part.length & 0xffff;
    head[3] = nlen & 0xff;
    head[4] = (nlen >> 8) & 0xff;
    blocks.push(head, part);
  }
  const idatBody = [new Uint8Array([0x78, 0x01]), ...blocks];
  const adler = new Uint8Array(4);
  new DataView(adler.buffer).setUint32(0, adler32(raw));
  idatBody.push(adler);
  const idat = concat(idatBody);

  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, width);
  ihdrView.setUint32(4, height);
  ihdr[8] = 8; // ビット深度
  ihdr[9] = 2; // カラータイプ: RGB
  // 圧縮・フィルタ・インタレースはすべて 0。

  return concat([
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", idat),
    chunk("IEND", new Uint8Array(0)),
  ]);
}

function concat(parts) {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}
