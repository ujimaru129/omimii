/**
 * 見本アプリ (ADR-0044): an internal Android build (eas.json profile "sample") that is preview mode
 * with its sample media inside, so it runs on a phone without any server. app.config.ts refuses
 * this flag for a production (store) build, and the sample build has its own app id and name.
 */
export const sampleBuild = process.env.EXPO_PUBLIC_SAMPLE_BUILD === "1";

/**
 * Preview mode: the whole app runs on in-memory sample data (no API, Supabase or store), so the UI
 * can be reviewed in a browser or simulator before audio, store products and servers exist.
 *
 * Only possible in development builds (__DEV__) with EXPO_PUBLIC_PREVIEW=1, or in the 見本アプリ, and
 * always shown with a visible banner. Production builds can never enter it (__DEV__ is false there
 * and app.config.ts refuses EXPO_PUBLIC_SAMPLE_BUILD for them).
 */
export const previewMode = (__DEV__ && process.env.EXPO_PUBLIC_PREVIEW === "1") || sampleBuild;

/** Base URL serving the synthetic test tones (jobs/transcode/out). Empty = previews/playback show an error. */
export const previewMediaBase = (process.env.EXPO_PUBLIC_PREVIEW_MEDIA_URL ?? "").replace(/\/$/, "");
