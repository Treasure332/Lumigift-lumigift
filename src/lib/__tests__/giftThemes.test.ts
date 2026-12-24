/**
 * @jest-environment node
 *
 * Unit tests for src/lib/giftThemes.ts (Issue #700).
 *
 * Covers:
 *  - GIFT_THEMES contains at least 8 themes
 *  - Each theme has the required fields
 *  - getThemeById returns the correct theme for a known id
 *  - getThemeById returns undefined for an unknown id
 *  - resolveTheme returns the theme for a known id
 *  - resolveTheme falls back to DEFAULT_THEME for unknown id
 *  - resolveTheme falls back to DEFAULT_THEME for null/undefined
 *  - DEFAULT_THEME is "classic" and is included in GIFT_THEMES
 */

import { GIFT_THEMES, DEFAULT_THEME, getThemeById, resolveTheme } from "../giftThemes";

describe("GIFT_THEMES", () => {
  it("contains at least 8 theme options", () => {
    expect(GIFT_THEMES.length).toBeGreaterThanOrEqual(8);
  });

  it("every theme has required fields", () => {
    for (const theme of GIFT_THEMES) {
      expect(theme.id).toBeTruthy();
      expect(theme.name).toBeTruthy();
      expect(theme.emoji).toBeTruthy();
      expect(theme.background).toBeTruthy();
      expect(theme.textColor).toBeTruthy();
      expect(theme.accentColor).toBeTruthy();
    }
  });

  it("all theme ids are unique", () => {
    const ids = GIFT_THEMES.map((t) => t.id);
    const unique = new Set(ids);
    expect(unique.size).toBe(ids.length);
  });
});

describe("DEFAULT_THEME", () => {
  it("is the classic theme", () => {
    expect(DEFAULT_THEME.id).toBe("classic");
  });

  it("is included in GIFT_THEMES", () => {
    expect(GIFT_THEMES).toContainEqual(DEFAULT_THEME);
  });
});

describe("getThemeById", () => {
  it("returns the correct theme for a known id", () => {
    const theme = getThemeById("ocean");
    expect(theme).toBeDefined();
    expect(theme!.id).toBe("ocean");
    expect(theme!.name).toBe("Ocean");
  });

  it("returns undefined for an unknown id", () => {
    expect(getThemeById("does-not-exist")).toBeUndefined();
  });

  it("returns undefined for an empty string", () => {
    expect(getThemeById("")).toBeUndefined();
  });

  it("is case-sensitive", () => {
    // ids are lowercase slugs; 'Ocean' should not match 'ocean'
    expect(getThemeById("Ocean")).toBeUndefined();
  });
});

describe("resolveTheme", () => {
  it("returns the matching theme for a known id", () => {
    const theme = resolveTheme("midnight");
    expect(theme.id).toBe("midnight");
  });

  it("falls back to DEFAULT_THEME for an unknown id", () => {
    const theme = resolveTheme("nonexistent");
    expect(theme).toEqual(DEFAULT_THEME);
  });

  it("falls back to DEFAULT_THEME for null", () => {
    const theme = resolveTheme(null);
    expect(theme).toEqual(DEFAULT_THEME);
  });

  it("falls back to DEFAULT_THEME for undefined", () => {
    const theme = resolveTheme(undefined);
    expect(theme).toEqual(DEFAULT_THEME);
  });

  it("falls back to DEFAULT_THEME for empty string", () => {
    const theme = resolveTheme("");
    expect(theme).toEqual(DEFAULT_THEME);
  });
});
