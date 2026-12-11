/**
 * Preview mode: the whole app runs on in-memory sample data (no API, Supabase or store), so the UI
 * can be reviewed in a browser or simulator before audio, store products and servers exist.
 *
 * Only possible in development builds (__DEV__) with EXPO_PUBLIC_PREVIEW=1, and always shown with
 * a visible banner. Production builds can never enter it (__DEV__ is false there).
 */
export const previewMode = __DEV__ && process.env.EXPO_PUBLIC_PREVIEW === "1";

/** Base URL serving the synthetic test tones (jobs/transcode/out). Empty = previews/playback show an error. */
export const previewMediaBase = (process.env.EXPO_PUBLIC_PREVIEW_MEDIA_URL ?? "").replace(/\/$/, "");
