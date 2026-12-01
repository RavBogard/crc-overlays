/** Defaults shown immediately in a new graphic editor and applied to new server drafts. */
export const NEW_OVERLAY_PRESENTATION_DEFAULTS = {
  verticalAlignment: 'top',
  legacyTitleWatermark: true,
  keepHyphenatedWords: true,
  hebrewFontFamily: 'noto-sans',
  // New graphics size a serif Hebrew font to match Noto Sans Hebrew (lib/player.ts HEBREW_FONT_MATCH).
  hebrewFontMatch: true,
} as const;
