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
