export const APPEARANCE_MODES = [
  ["system", "Follow Windows"],
  ["light", "Always Day"],
  ["dark", "Always Night"],
] as const;

export const DAY_THEMES = [
  ["paper", "Paper"],
  ["mist", "Mist"],
  ["sage", "Sage"],
  ["apricot", "Apricot"],
  ["sea-glass", "Sea Glass"],
  ["lavender", "Lavender"],
  ["petal", "Petal"],
] as const;

export const NIGHT_THEMES = [
  ["graphite", "Graphite"],
  ["slate", "Slate"],
  ["forest", "Forest"],
  ["ember", "Ember"],
  ["deep-teal", "Deep Teal"],
  ["plum", "Plum"],
  ["burgundy", "Burgundy"],
] as const;

export const ACCENT_OVERRIDES = [
  ["violet", "Violet"],
  ["blue", "Blue"],
  ["green", "Green"],
  ["orange", "Orange"],
  ["teal", "Teal"],
  ["rose", "Rose"],
] as const;

export type DayTheme = (typeof DAY_THEMES)[number][0];
export type NightTheme = (typeof NIGHT_THEMES)[number][0];
export type Accent = (typeof ACCENT_OVERRIDES)[number][0];

export type Appearance = {
  dayTheme: DayTheme;
  nightTheme: NightTheme;
  accentOverride: Accent | null;
};

export function loadAppearance(stored: Partial<Appearance> & { accent?: unknown }): Appearance {
  // Violet was the default in older versions and is the accent of Paper and Graphite.
  const override = stored.accentOverride === undefined && stored.accent !== "violet"
    ? stored.accent
    : stored.accentOverride;
  return {
    dayTheme: DAY_THEMES.find(([id]) => id === stored.dayTheme)?.[0] ?? "paper",
    nightTheme: NIGHT_THEMES.find(([id]) => id === stored.nightTheme)?.[0] ?? "graphite",
    accentOverride: ACCENT_OVERRIDES.find(([id]) => id === override)?.[0] ?? null,
  };
}

/** Keep both choices on the root so the system mode can switch through CSS. */
export function applyAppearance({ dayTheme, nightTheme, accentOverride }: Appearance) {
  const { dataset } = document.documentElement;
  dataset.dayTheme = dayTheme;
  dataset.nightTheme = nightTheme;
  if (accentOverride) dataset.accent = accentOverride;
  else delete dataset.accent;
}
