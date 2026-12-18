/**
 * @jest-environment node
 *
 * QR encoder (issue #635). Reed–Solomon and format-bit vectors come from the
 * ISO/IEC 18004 worked examples ("HELLO WORLD", version 1-M, mask 0).
 */
import {
  QrTooLongError,
  encodeQr,
  getFormatBits,
  getNumDataCodewords,
  getNumRawDataModules,
  qrToSvg,
  reedSolomonRemainder,
} from "@/lib/qr";

describe("Reed-Solomon", () => {
  it("matches the spec's worked example (HELLO WORLD, 1-M)", () => {
    const data = [32, 91, 11, 120, 209, 114, 220, 77, 67, 64, 236, 17, 236, 17, 236, 17];
    expect(reedSolomonRemainder(data, 10)).toEqual([196, 35, 39, 119, 235, 215, 231, 226, 93, 23]);
  });
});

describe("format bits", () => {
  it("level M, mask 0 is 101010000010010", () => {
    expect(getFormatBits(0)).toBe(0b101010000010010);
  });

  it("every mask yields a distinct 15-bit value", () => {
    const values = new Set(Array.from({ length: 8 }, (_, m) => getFormatBits(m)));
    expect(values.size).toBe(8);
    for (const v of values) expect(v).toBeLessThan(1 << 15);
  });
});

describe("capacity", () => {
  it("raw module counts match the spec table", () => {
    expect(getNumRawDataModules(1)).toBe(208);
    expect(getNumRawDataModules(2)).toBe(359);
    expect(getNumRawDataModules(7)).toBe(1568);
    expect(getNumRawDataModules(10)).toBe(2336);
  });

  it("data codeword counts (level M) match the spec table", () => {
    expect([1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(getNumDataCodewords)).toEqual([
      16, 28, 44, 64, 86, 108, 124, 154, 182, 216,
    ]);
  });
});

describe("encodeQr", () => {
  const countDark = (m: boolean[][]) => m.flat().filter(Boolean).length;

  it("uses version 1 (21x21) for short input", () => {
    expect(encodeQr("HELLO WORLD")).toHaveLength(21);
  });

  it("grows with the payload (version = (size-17)/4)", () => {
    const small = encodeQr("a".repeat(10)).length;
    const big = encodeQr("a".repeat(150)).length;
    expect(big).toBeGreaterThan(small);
    expect((big - 17) % 4).toBe(0);
  });

  it("draws the three finder patterns, timing lines and the dark module", () => {
    const m = encodeQr("otpauth://totp/Lumigift:%2B2348012345678?secret=ABCDEFGHIJKLMNOP");
    const n = m.length;
    // finder: 7x7 dark ring, light ring, 3x3 dark core
    for (const [ox, oy] of [
      [0, 0],
      [n - 7, 0],
      [0, n - 7],
    ]) {
      for (let i = 0; i < 7; i++) {
        expect(m[oy][ox + i]).toBe(true);
        expect(m[oy + 6][ox + i]).toBe(true);
        expect(m[oy + i][ox]).toBe(true);
        expect(m[oy + i][ox + 6]).toBe(true);
      }
      expect(m[oy + 1][ox + 1]).toBe(false);
      expect(m[oy + 3][ox + 3]).toBe(true);
    }
    // timing patterns alternate between the finders
    for (let i = 8; i < n - 8; i++) {
      expect(m[6][i]).toBe(i % 2 === 0);
      expect(m[i][6]).toBe(i % 2 === 0);
    }
    expect(m[n - 8][8]).toBe(true); // always-dark module
  });

  it("is deterministic and roughly balanced", () => {
    const a = encodeQr("https://example.com/some/path?x=1");
    const b = encodeQr("https://example.com/some/path?x=1");
    expect(a).toEqual(b);
    const ratio = countDark(a) / (a.length * a.length);
    expect(ratio).toBeGreaterThan(0.35);
    expect(ratio).toBeLessThan(0.65);
  });

  it("encodes a typical otpauth URI (~130 bytes) within version 10", () => {
    const uri =
      "otpauth://totp/Lumigift:%2B2348012345678?secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP&issuer=Lumigift&algorithm=SHA1&digits=6&period=30";
    const m = encodeQr(uri);
    expect(m.length).toBeLessThanOrEqual(57);
    expect(m.length).toBeGreaterThan(21);
  });

  it("handles multi-byte UTF-8", () => {
    expect(() => encodeQr("Ẹ̀bùn — gift 🎁")).not.toThrow();
  });

  it("rejects input larger than version 10 can hold", () => {
    expect(() => encodeQr("x".repeat(300))).toThrow(QrTooLongError);
  });
});

describe("qrToSvg", () => {
  it("returns a self-contained SVG with a quiet zone", () => {
    const svg = qrToSvg("HELLO WORLD", 5);
    expect(svg.startsWith("<svg ")).toBe(true);
    expect(svg).toContain('viewBox="0 0 29 29"'); // 21 modules + 2*4 border
    expect(svg).toContain('width="145"'); // 29 * 5
    expect(svg).toContain('fill="#ffffff"');
    expect(svg).toContain("<path ");
  });

  it("never contains script or attacker-controlled markup", () => {
    const svg = qrToSvg('"><script>alert(1)</script>');
    expect(svg).not.toMatch(/<script|onload|javascript:/i);
    expect((svg.match(/<(\w+)/g) ?? []).sort()).toEqual(["<path", "<rect", "<svg"]);
  });
});
