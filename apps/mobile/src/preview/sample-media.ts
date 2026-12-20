import { Asset } from "expo-asset";
import TONE from "../../assets/sample/tone-600s.m4a";
import TONE_PREVIEW from "../../assets/sample/tone-preview.m4a";
import P01 from "../../assets/sample/photo-01.jpg";
import P02 from "../../assets/sample/photo-02.jpg";
import P03 from "../../assets/sample/photo-03.jpg";
import P04 from "../../assets/sample/photo-04.jpg";
import P05 from "../../assets/sample/photo-05.jpg";
import P06 from "../../assets/sample/photo-06.jpg";
import P07 from "../../assets/sample/photo-07.jpg";
import P08 from "../../assets/sample/photo-08.jpg";
import SPREAD from "../../assets/sample/spread.jpg";

/**
 * The 見本アプリ's own media (ADR-0044): a synthetic test tone and generated sample photos, inside the
 * app so it needs no server. Loaded only by data.ts when EXPO_PUBLIC_SAMPLE_BUILD=1 — the import there
 * sits behind that inlined check, so other builds do not carry these files.
 */
export interface SampleMedia {
  delivery: string;
  preview: string;
  /** 8 upright 2:3 photos (1067×1600). */
  photos: string[];
  /** One two-page spread (2134×1600: two 2:3 pages, 4:3). */
  spread: string;
}

export async function loadSampleMedia(): Promise<SampleMedia> {
  const [tone, preview, spread, ...photos] = await Asset.loadAsync([TONE, TONE_PREVIEW, SPREAD, P01, P02, P03, P04, P05, P06, P07, P08]);
  const uri = (a: Asset | undefined) => a?.localUri ?? a?.uri ?? "";
  return { delivery: uri(tone), preview: uri(preview), spread: uri(spread), photos: photos.map(uri) };
}
