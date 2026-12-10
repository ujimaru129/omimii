import { handleMedia, type MediaEnv } from "./handler";

// Do not log request URLs: they carry the media ticket (SPEC 6). Errors are logged without the URL.
export default {
  async fetch(req: Request, env: MediaEnv): Promise<Response> {
    try {
      return await handleMedia(req, env);
    } catch (err) {
      console.error("media worker error", err instanceof Error ? err.name : "unknown");
      return new Response(null, { status: 503, headers: { "cache-control": "no-store", "retry-after": "2" } });
    }
  },
};
