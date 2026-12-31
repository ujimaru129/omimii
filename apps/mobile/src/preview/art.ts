import { darkenForWhiteText } from "@mimii/domain";
import { Asset } from "expo-asset";
import bokeh from "./art/bokeh.jpg";
import curtain from "./art/curtain.jpg";
import dusk from "./art/dusk.jpg";
import lamp from "./art/lamp.jpg";
import leaves from "./art/leaves.jpg";
import linen from "./art/linen.jpg";
import moon from "./art/moon.jpg";
import rain from "./art/rain.jpg";
import windowLight from "./art/window.jpg";

/**
 * Preview-only stand-in jackets: procedurally generated, person-free images (night bokeh, a lamp,
 * sheets, a curtain, rain on glass…) so the photo-led layout can be reviewed before approved cast
 * photography exists. Never used outside preview mode (the real API supplies artworkUrl).
 */
const ART = { lamp, linen, curtain, bokeh, moon, rain, window: windowLight, dusk, leaves } as const;
export type PreviewArtKey = keyof typeof ART;

/** Scene (theme index) → image, so the same scene looks the same across casts. */
const BY_THEME: PreviewArtKey[] = ["lamp", "linen", "curtain", "bokeh", "moon"];
const SETS: PreviewArtKey[] = ["window", "dusk", "leaves", "rain", "bokeh"];

const uri = (k: PreviewArtKey) => Asset.fromModule(ART[k]).uri;
export const previewThemeArt = (themeIndex: number) => uri(BY_THEME[themeIndex % BY_THEME.length] ?? "lamp");
export const previewSetArt = (castIndex: number) => uri(SETS[castIndex % SETS.length] ?? "window");
export const previewSleepArt = () => uri("rain");

/**
 * The colour of each stand-in image (ADR-0048 §2: the mean of its bottom quarter), as the server would
 * return it in `artColor` (already darkened for white text, ADR-0048 §2).
 */
const COLOR: Record<PreviewArtKey, string> = {
  lamp: "#7A4929", linen: "#C1BEB7", curtain: "#B2A393", bokeh: "#322E31", moon: "#1A2033",
  rain: "#AF8C87", window: "#8E8273", dusk: "#2E2F3E", leaves: "#A6997C",
};
export const previewThemeArtColor = (themeIndex: number) => darkenForWhiteText(COLOR[BY_THEME[themeIndex % BY_THEME.length] ?? "lamp"]);
export const previewSetArtColor = (castIndex: number) => darkenForWhiteText(COLOR[SETS[castIndex % SETS.length] ?? "window"]);
export const previewSleepArtColor = () => darkenForWhiteText(COLOR.rain);
/** The bundled sample photos (見本アプリ, assets/sample/photo-01…08.jpg), by index. */
export const SAMPLE_PHOTO_COLORS = ["#261527", "#0B1122", "#432620", "#102125", "#20101F", "#151428", "#371D14", "#11152F"].map((c) => darkenForWhiteText(c));
