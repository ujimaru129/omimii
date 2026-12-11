/** Design tokens (SPEC 3): dark, generous spacing, 8pt grid, 44pt/48dp minimum tap targets. */
export const theme = {
  bg: "#14131C",
  card: "#211F2C",
  text: "#F4F1FA",
  sub: "#BBB5C8",
  accent: "#D9C4F1",
  onAccent: "#14131C",
  error: "#FFB4AB",
  border: "#34313F",
  radius: 16,
  minTap: 48,
  space: (n: number) => n * 8,
  font: { h1: 24, h2: 20, body: 16, small: 13 },
} as const;
