import type { FetchLike } from "../api/http.ts";

let artworkFetch: FetchLike | undefined;
const READ_TIMEOUT_MS = 3000;

/** Platform's fetch, for reading artwork again to decode it off the main thread. Unset, artwork is drawn as served. */
export function useArtworkFetch(fetch: FetchLike | undefined): void {
    artworkFetch = fetch;
}

/** Whether artworkBitmap can read artwork at all, so callers without it keep their synchronous path. */
export function canReadArtwork(): boolean {
    return artworkFetch !== undefined;
}

/**
 * Decodes artwork at the given size off the main thread (createImageBitmap of the fetched bytes). Undefined when no
 * fetch is installed, the server refuses CORS, or the runtime cannot decode the type (SVG); callers keep their old path.
 */
export async function artworkBitmap(url: string, size: { width: number; height: number }): Promise<ImageBitmap | undefined> {
    const read = artworkFetch;
    if (read === undefined) return undefined;
    try {
        // A loaded card waits for this copy before it fades in, so a stalled read falls back to the original.
        const response = await read(url, { mode: "cors", credentials: "omit", referrerPolicy: "no-referrer", signal: AbortSignal.timeout(READ_TIMEOUT_MS) });
        if (!response.ok) return undefined;
        return await createImageBitmap(await response.blob(), { resizeWidth: size.width, resizeHeight: size.height, resizeQuality: "medium" });
    } catch {
        return undefined;
    }
}
