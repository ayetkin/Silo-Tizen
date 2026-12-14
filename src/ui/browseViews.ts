// DOM for the browse screens: shared pieces, Home, catalog pages and search. Each view function
// returns a View for FocusHost: the nodes and their focus zones. Nothing here fetches; presses
// call the handlers passed in. Item and season pages are in browseDetails.ts.

import { hasCards, holdsCollections, type Card, type CardOverlay, type CatalogPage, type HomeSection, type UserLibrary } from "../contracts/v2/catalog.ts";
import { markEnglishOnly } from "../i18n/direction.ts";
import { serverText, translate } from "../i18n/translate.ts";
import { errorHeadline, errorMessage, type ErrorState } from "./errorState.ts";
import type { FocusItem, View, Zone } from "./browseFocus.ts";
import { artworkUrl, type Destination, type EpisodeSelection, type SeriesLine, browseCardDestination, destinationOf } from "./browseModel.ts";
import { type CardOverlayPrefs, overlayLayer, watchStatus } from "./cardOverlays.ts";
import { homeCaption } from "./cardPresentation.ts";
import type { CardMenuOptions, MenuCard } from "./cardActions.ts";
import type { HomeDismissal } from "../api/detailOperations.ts";
import { artworkMark, artworkSymbol, defaultArtwork, type ArtworkSymbol, type DefaultArtworkFactory } from "./defaultArtwork.ts";
import { blurEpisodeStill, cardUsesBackdrop, hidesCardImage, type EpisodeSpoilerSettings } from "./episodeSpoilers.ts";
import { thumbhashCanvas } from "./heroBackdrop.ts";
import { el } from "./screen.ts";
import type { MediaChoice } from "./watchPartyChoice.ts";
import { artworkBitmap, canReadArtwork } from "./artworkFetch.ts";

/** Home artwork widths in browse.css (Apple SiloTheme poster and EpisodeThumbCard widths); badges scale from them. */
const HOME_POSTER_WIDTH = 176;
const HOME_STILL_WIDTH = 360;
const HOME_ROW_CARDS = 20;

/** Cards per grid row; matches the fixed card width in browse.css. */
export const GRID_COLUMNS = 6;

export interface ViewContext {
    /** Resolves relative artwork references. */
    readonly baseUrl: string;
    readonly open: (destination: Destination) => void;
    /** `title` is false for a card that is no title (a collection), which has no detail for the hero to read. */
    readonly preview?: (card: Card, row: string, continuing?: boolean, featured?: boolean, title?: boolean) => void;
    /** The name of another profile on this login that made a shared collection, for its "by Name" line; undefined for the acting profile, an unknown profile, and while the list is still being read. */
    readonly ownerName?: (creatorProfileId: string | undefined) => string | undefined;
    readonly continueWatching?: boolean;
    /** Apple `SectionRow.layout` on tvOS. Unset keeps the Continue Watching still and poster otherwise. */
    /** "grid" sizes each card by its own type: poster, or square for an audiobook. */
    readonly cardLayout?: "poster" | "thumbnail" | "square" | "grid";
    /** Home captions episodes with their series and an `S01E02 · Pilot` line, as Apple TV does. */
    readonly homeCaptions?: boolean;
    readonly posterScale?: () => number;
    /** Standard poster width for a section grid; Home keeps its existing row width. */
    readonly posterWidth?: number;
    /** The profile's poster badges, read when a Home row renders; undefined while unknown, failed or off. */
    readonly cardOverlays?: () => CardOverlayPrefs | undefined;
    /** A row may provide a captured preference document; otherwise catalog cards read the shared preferences. */
    readonly overlays?: CardOverlayPrefs | undefined;
    /** Continue Watching badges for the file the viewer last played, once Home's detail reads know it. */
    readonly savedFileOverlay?: (card: Card) => CardOverlay | undefined;
    readonly resume?: (id: string, title: string, line?: SeriesLine) => void;
    readonly playEpisode?: (id: string, title: string, startOver?: boolean, selection?: EpisodeSelection) => void;
    readonly quickActions?: ((card: MenuCard, options: CardMenuOptions) => void) | undefined;
    /** The server `section_type` of the feed row a card sits in; SectionRow gives every row's cards the watched row. */
    readonly homeRow?: string;
    /** Home's own rows, whose Continue Watching and Next Up cards can be removed. */
    readonly homeDismissals?: boolean;
    readonly cardDestination?: (card: Card) => Destination | undefined;
    /** The library whose Browse grid the cards sit in (Apple browseLibraryId); a title opened there carries it to Details. */
    readonly libraryId?: string;
    /** Captions a series with the years it ran (Apple CardYears), as Home rows and catalog grids do; Watchlist, Favorites and More Like This show its year. */
    readonly seriesYears?: boolean;
    /** Whether a title's logo may replace its text title on Details: Home's remembered answer. Absent reads as off. */
    readonly titleArt?: () => boolean;
    /** Profile spoiler switches. Absent reads as both off. */
    readonly spoilers?: () => EpisodeSpoilerSettings;
    /** WatchPartyEntry: offered while the experimental switch is on and the server can host a party; open starts a room with the title. */
    readonly watchParty?: { readonly offered: () => boolean; readonly label: () => string; readonly open: (choice: MediaChoice) => void };
}

function spoilerSettings(context: ViewContext): EpisodeSpoilerSettings {
    return context.spoilers?.() ?? { hidesImages: false, hidesOverviews: false };
}

/** Only catalog media receives hold/right-click actions; navigation tiles keep their clicks. */
export function mediaItem(item: FocusItem, card: MenuCard, context: ViewContext, options: CardMenuOptions = {}): FocusItem {
    if (context.quickActions === undefined || !["movie", "series", "episode", "season", "audiobook"].includes(card.type)) return item;
    const quickAction = (): void => context.quickActions?.(card, options);
    item.element.addEventListener("contextmenu", event => { event.preventDefault(); item.element.focus({ preventScroll: true }); quickAction(); });
    return { ...item, quickAction };
}

export function actionButton(key: string, label: string, onPress: () => void): FocusItem {
    const element = el("button", "browse-button", label);
    element.type = "button";
    element.setAttribute("data-focus", key);
    element.addEventListener("click", onPress);
    return { key, element };
}

/** Apple ErrorView.recoveryPlan: a 401 offers sign-in, a 403 or 404 prefers leaving, and otherwise Try Again is the only action. */
export function recoveryActions(error: Pick<ErrorState, "kind" | "signIn">, retry: FocusItem, back?: FocusItem, signIn?: FocusItem): FocusItem[] {
    const items: FocusItem[] = [];
    if (error.signIn && signIn !== undefined) items.push(signIn);
    if (back !== undefined && (error.kind === "notFound" || error.kind === "notAllowed")) items.push(back);
    items.push(retry);
    return items;
}

/**
 * Apple ErrorView: icon, headline, message, then the recovery plan's buttons in a column. Manage Servers leads the
 * secondary buttons; Go Back appears only for Not found or Not allowed, since the remote's Back already leaves.
 */
type ShownError = ErrorState;

/** Apple ErrorState: a 401, 403 or 404 keeps Apple's headline and copy, any other failure keeps the route's own message, as a key where Apple has the words. */
export function failureError(failure: string, stored: ShownError | undefined): ShownError {
    return stored !== undefined && stored.kind !== "generic" ? stored : { kind: "generic", body: stored?.route ?? { text: failure }, signIn: false };
}

export function errorView(name: string, error: ShownError, retry: () => void, back?: () => void, signIn?: () => void, manageServers?: () => void): View {
    const [primary, ...secondary] = recoveryActions(
        error,
        actionButton("retry", translate("shell.errorView.tryAgain"), retry),
        back === undefined ? undefined : actionButton("go-back", translate("player.goBack"), back),
        signIn === undefined ? undefined : actionButton("sign-in", translate("settings.accounts.signInAgain"), signIn),
    );
    const manage = manageServers === undefined ? [] : [actionButton("manage-servers", translate("shell.errorView.manageServers"), manageServers)];
    const items = primary === undefined ? manage : [primary, ...manage, ...secondary];
    const page = searchState(errorHeadline(error), errorMessage(error), "details-failure", FAILURE_ICON);
    page.setAttribute("role", "alert");
    page.appendChild(zoneNode("browse-actions", items));
    return { name, content: [page], zones: [{ id: "status", layout: "column", items }], focus: { zone: "status", key: items[0]?.key ?? "retry" }, back };
}

const EXPLORE_MINIMUM_SCALE = 0.8;

/** SectionExploreAllCard keeps the current marquee while its row's trailing tile owns focus. */
export function exploreAllCard(rowTitle: string, key: string, wide: boolean, onPress: () => void): FocusItem {
    const element = el("button", "browse-card skyline-explore");
    element.type = "button";
    element.setAttribute("data-focus", key);
    const exploreAll = translate("rows.exploreAll");
    element.setAttribute("aria-label", `${exploreAll}, ${rowTitle}`);
    if (wide) element.classList.add("skyline-continue");
    const tile = el("span", "browse-art skyline-explore-tile");
    const icon = el("span", "skyline-explore-icon");
    icon.innerHTML = '<svg class="icon-forward" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M4 12h15M13 6l6 6-6 6" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    const label = el("span", "skyline-explore-label", exploreAll);
    tile.append(icon, label);
    element.appendChild(tile);
    // minimumScaleFactor(0.8) (SectionExploreAllCard.swift:61): a label wider than the tile shrinks to fit, down to 80%.
    // FocusHost places the view synchronously, so the tile is laid out by the next microtask; a poster-size change redraws it.
    queueMicrotask(() => {
        if (label.clientWidth === 0) return;
        const fit = label.clientWidth / label.scrollWidth;
        if (fit < 1) label.style.fontSize = `${parseFloat(getComputedStyle(label).fontSize) * Math.max(EXPLORE_MINIMUM_SCALE, fit)}px`;
    });
    element.addEventListener("click", onPress);
    return { key, element };
}

/** AsyncImageView `.surface` placeholder (`AsyncImageView.swift:242-275, :302`): ThumbHash or `--silo-surface-variant` while loading, with the symbol glyph on failure. */
export interface SurfaceArtworkPlaceholder { readonly surface: true; readonly symbol: ArtworkSymbol; }
export const surfaceArtwork = (symbol: ArtworkSymbol = "film"): SurfaceArtworkPlaceholder => ({ surface: true, symbol });

function isSurfacePlaceholder(fallback: string | Node | DefaultArtworkFactory | SurfaceArtworkPlaceholder): fallback is SurfaceArtworkPlaceholder {
    return typeof fallback === "object" && fallback !== null && "surface" in fallback && fallback.surface === true;
}

/**
 * An <img> for signed or presigned artwork, or the fallback when it is missing or fails. A `defaultArtwork`
 * factory fills the box as Apple's DefaultArtwork does and is called only when the fallback shows; a
 * `surfaceArtwork` placeholder keeps the surface or ThumbHash and adds its faint glyph on failure; any
 * other fallback sits in the text placeholder.
 * A `thumbhash` is AsyncImageView's placeholder (silo-apple 85679e7
 * `Components/Images/AsyncImageView.swift:218-229`, `:338-344`): it shows while the image loads and
 * stays when the image is missing.
 */
export function artwork(className: string, reference: string | undefined, baseUrl: string, fallback: string | Node | DefaultArtworkFactory | SurfaceArtworkPlaceholder, thumbhash?: string): HTMLElement {
    const box = el("div", className);
    const src = artworkUrl(reference, baseUrl);
    const drawn = typeof fallback === "function";
    const surface = isSurfacePlaceholder(fallback);
    const hasSurface = drawn || surface;
    const preview = hasSurface ? thumbhashCanvas(thumbhash, "browse-art-thumbhash") : undefined;
    if (preview !== undefined) box.appendChild(preview);
    const showFallback = (): void => {
        if (preview !== undefined && !surface) return;
        box.classList.add("browse-art-missing");
        if (surface) {
            const missing = el("div", "browse-art-surface-missing");
            missing.setAttribute("aria-hidden", "true");
            const mark = artworkMark(fallback.symbol, "browse-art-surface-glyph");
            mark.setAttribute("data-symbol", fallback.symbol);
            missing.appendChild(mark);
            if (preview === undefined) box.prepend(missing);
            else preview.after(missing);
        } else if (drawn) {
            // Drawn artwork is absolutely placed: first, so badges and progress added to the box stay above it.
            box.prepend(fallback());
        } else {
            const placeholder = el("span", "browse-art-fallback");
            placeholder.append(fallback);
            box.appendChild(placeholder);
        }
    };
    if (hasSurface) box.classList.add("browse-art-default");
    if (src === undefined) {
        showFallback();
        return box;
    }
    const image = el("img", "browse-art-image");
    image.alt = "";
    image.loading = "lazy";
    // The signed URL authorizes itself; send nothing else about the app to the image host.
    image.referrerPolicy = "no-referrer";
    image.addEventListener("error", () => {
        // A downscaled copy that fails to load falls back to the original art.
        if (image.src !== src) { image.src = src; return; }
        if (image.parentNode === box) {
            box.removeChild(image);
        }
        showFallback();
    });
    // AsyncImageView fades a loaded image in with easeOut(fastDuration) unless a decode was already in memory
    // (silo-apple 85679e7 `Components/Images/AsyncImageView.swift:80-86`, `:123`; `Theme/SiloTheme.swift:164`).
    let shrinking = false;
    image.addEventListener("load", () => {
        const loaded = (): void => { image.classList.add("is-loaded"); };
        if (image.src !== src) {
            // A copy made for a smaller box goes back to the original, which is downscaled again for this one.
            if (undersized(image, box)) { image.src = src; return; }
            void image.decode().then(loaded, loaded);
            return;
        }
        const size = !shrinking && canReadArtwork() ? drawnSize(image, box) : undefined;
        if (size === undefined) { void image.decode().then(loaded, loaded); return; }
        shrinking = true;
        void downscaledArtwork(src, size).then(small => {
            if (small === undefined) { void image.decode().then(loaded, loaded); return; }
            rememberDownscaled(src, small);
            image.src = small;
        });
    });
    image.src = downscaledCopies.get(src) ?? src;
    if (image.complete && image.naturalWidth > 0) image.classList.add("is-cached");
    box.appendChild(image);
    return box;
}

/** Downscaled copies by original URL, so a redrawn card never decodes the original again. */
const downscaledCopies = new Map<string, string>();
/** About 6 MB of data: URLs at 15 KB a card. */
const DOWNSCALED_COPIES_KEPT = 400;

function rememberDownscaled(src: string, copy: string): void {
    downscaledCopies.delete(src);
    downscaledCopies.set(src, copy);
    if (downscaledCopies.size > DOWNSCALED_COPIES_KEPT) {
        const oldest = downscaledCopies.keys().next().value;
        if (oldest !== undefined) downscaledCopies.delete(oldest);
    }
}

/** Whether a downscaled copy has fewer pixels than its box draws. */
function undersized(image: HTMLImageElement, box: HTMLElement): boolean {
    const scale = Math.max(1, window.devicePixelRatio);
    const width = box.clientWidth * scale, height = box.clientHeight * scale;
    if (width <= 0 || height <= 0) return false;
    return Math.max(width / image.naturalWidth, height / image.naturalHeight) > 1;
}

/** Card art is downscaled once it is drawn below this share of its natural size. */
const DOWNSCALE_BELOW = 0.8;
/** Headroom over the box, so the 1.05 focus scale still draws from real pixels. */
const DOWNSCALE_HEADROOM = 1.1;

/**
 * The pixel size an image covers its box at (object-fit: cover), with headroom, when that is well below its
 * natural size. A 1920 px backdrop on a 360 px card cost the Mali-G31 QE55Q60C (Tizen 9) about 300 ms
 * of raster decode each, repeated whenever the decode cache evicted it, which stalled every rail and grid.
 */
function drawnSize(image: HTMLImageElement, box: HTMLElement): { width: number; height: number } | undefined {
    const naturalWidth = image.naturalWidth, naturalHeight = image.naturalHeight;
    const width = box.clientWidth, height = box.clientHeight;
    if (naturalWidth <= 0 || naturalHeight <= 0 || width <= 0 || height <= 0) return undefined;
    const scale = Math.max(width / naturalWidth, height / naturalHeight) * DOWNSCALE_HEADROOM * Math.max(1, window.devicePixelRatio);
    if (scale >= DOWNSCALE_BELOW) return undefined;
    return { width: Math.ceil(naturalWidth * scale), height: Math.ceil(naturalHeight * scale) };
}

/**
 * Re-encodes artwork at the size it is drawn, decoding and scaling off the main thread. Undefined when the server
 * refuses CORS or the runtime cannot decode the type (SVG), so the caller keeps the original image.
 * A data: URL because the widget CSP's `img-src * data:` excludes blob: (docs/tizen-platform.md).
 */
export async function downscaledArtwork(url: string, size: { width: number; height: number }): Promise<string | undefined> {
    const bitmap = await artworkBitmap(url, size);
    if (bitmap === undefined) return undefined;
    try {
        const canvas = new OffscreenCanvas(size.width, size.height);
        try { canvas.getContext("2d")?.drawImage(bitmap, 0, 0); } finally { bitmap.close(); }
        const blob = await canvas.convertToBlob({ type: "image/webp", quality: 0.9 });
        return await new Promise<string | undefined>(resolve => {
            const reader = new FileReader();
            reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : undefined);
            reader.onerror = () => resolve(undefined);
            reader.readAsDataURL(blob);
        });
    } catch {
        return undefined;
    }
}

export function thumbnailProgress(fraction: number): HTMLElement {
    const progress = el("span", "skyline-progress");
    const fill = el("span", "skyline-progress-fill");
    fill.style.width = `${Math.min(100, Math.max(0, fraction * 100))}%`;
    progress.appendChild(fill);
    return progress;
}

function episodeLine(card: Card): SeriesLine | undefined {
    if (card.type !== "episode") return undefined;
    const seriesTitle = card.seriesTitle;
    const seasonNumber = card.seasonNumber;
    const episodeNumber = card.episodeNumber;
    if (seriesTitle === undefined && seasonNumber === undefined && episodeNumber === undefined) return undefined;
    return {
        ...(seriesTitle === undefined ? {} : { seriesTitle }),
        ...(seasonNumber === undefined ? {} : { seasonNumber }),
        ...(episodeNumber === undefined ? {} : { episodeNumber }),
    };
}

/** Undefined for media this client does not browse. */
export function cardItem(card: Card, context: ViewContext): FocusItem | undefined {
    const chosen = context.cardDestination?.(card) ?? (card.type === "season" ? destinationOf(card) : browseCardDestination(card));
    // TVLibraryGridView.swift:225: a title opened from a library's grid carries that library.
    const found = chosen?.kind === "item" && context.libraryId !== undefined ? { ...chosen, libraryId: context.libraryId } : chosen;
    // Only feed-row cards (Apple SectionItem) seed the loading frame's logo; catalog cards (BrowseItem) carry none.
    // silo-apple 3651342 Navigation/Route.swift:155,180,209 and Networking/Models.swift:242.
    const destination = found?.kind === "item" && found.seed?.logoUrl !== undefined && context.homeRow === undefined ? { ...found, seed: { ...found.seed, logoUrl: undefined } } : found;
    if (destination === undefined) {
        return undefined;
    }
    const element = el("button", "browse-card");
    element.type = "button";
    element.setAttribute("data-focus", card.id);
    const continuing = context.continueWatching === true;
    const thumbnail = context.cardLayout === "thumbnail" || (context.cardLayout === undefined && continuing);
    // Rows follow their own layout (SectionRow.layout); a grid squares each audiobook cover (CatalogGrid).
    const square = !thumbnail && (context.cardLayout === "square" || ((context.cardLayout === undefined || context.cardLayout === "grid") && card.type === "audiobook"));
    if (square) element.classList.add("browse-card-square");
    const backdrop = cardUsesBackdrop(card, thumbnail);
    const art = artwork("browse-art", backdrop ? card.backdropUrl : card.posterUrl, context.baseUrl, defaultArtwork(artworkSymbol(card.type)), backdrop ? card.backdropThumbhash : card.posterThumbhash);
    if (hidesCardImage(card, spoilerSettings(context), thumbnail)) blurEpisodeStill(art);
    element.appendChild(art);
    if (thumbnail) {
        element.classList.add("skyline-continue");
        // EpisodeThumbCard draws ProgressBar on every thumbnail row, Continue Watching included.
        if (card.positionSeconds !== undefined && card.durationSeconds !== undefined && card.durationSeconds > 0 && card.positionSeconds > 0) {
            element.firstElementChild?.appendChild(thumbnailProgress(card.positionSeconds / card.durationSeconds));
        }
    }
    // Badges sit under the progress bar and the watch status, which win a shared corner.
    const saved = continuing ? context.savedFileOverlay?.(card) : undefined;
    const scale = context.homeCaptions === true ? context.posterScale?.() ?? 1 : 1;
    const artWidth = (thumbnail ? HOME_STILL_WIDTH : context.posterWidth ?? (context.homeCaptions === true ? HOME_POSTER_WIDTH : 260)) * scale;
    const overlays = context.overlays ?? context.cardOverlays?.();
    const badges = overlays === undefined ? undefined : overlayLayer(saved === undefined ? card : { ...card, overlay: saved }, overlays, thumbnail ? "wide" : "poster", artWidth, context.baseUrl);
    if (badges !== undefined) element.firstElementChild?.insertBefore(badges, element.firstElementChild.querySelector(".skyline-progress"));
    // TVMediaCard.swift:237-243 draws CardWatchStatus on every poster; a still keeps EpisodeThumbCard's check (:211-225).
    const status = thumbnail ? undefined : watchStatus(card, artWidth);
    if (status !== undefined) element.firstElementChild?.appendChild(status);
    if (thumbnail && card.played === true) {
        const tick = el("span", "browse-watched");
        tick.appendChild(el("span", "silo-sr-only", "Watched"));
        element.firstElementChild?.appendChild(tick);
    }
    const caption = homeCaption(card, context.homeCaptions === true && thumbnail, context.seriesYears === true);
    element.appendChild(el("span", "browse-card-title", caption.title));
    if (caption.line !== undefined) {
        element.appendChild(el("span", "browse-card-subtitle", caption.line));
    }
    element.addEventListener("click", () => context.open(destination));
    element.addEventListener("focus", () => context.preview?.(card, "Browse"));
    const line = episodeLine(card);
    const play = card.type === "movie" || card.type === "episode" ? () => context.resume?.(card.id, card.title, line) : undefined;
    const sectionRow = context.homeRow !== undefined;
    const home = context.homeDismissals === true;
    return mediaItem({ key: card.id, element, ...(play === undefined ? {} : { play }) }, card, context, { play: continuing ? play : undefined, dismissal: home ? homeDismissal(card, context.homeRow) : undefined, home, sectionRow, wide: thumbnail });
}

export function cardItems(cards: readonly Card[], context: ViewContext): FocusItem[] {
    const result: FocusItem[] = [];
    for (const card of cards) {
        const item = cardItem(card, context);
        if (item !== undefined) {
            result.push(item);
        }
    }
    return result;
}

export function zoneNode(className: string, items: readonly FocusItem[]): HTMLElement {
    const node = el("div", className);
    for (const item of items) {
        node.appendChild(item.element);
    }
    return node;
}

export function heading(text: string): HTMLElement {
    return el("h1", "browse-title", text);
}

export function lines(texts: readonly string[], tone: "info" | "error" = "info"): HTMLElement[] {
    return texts.map((text, index) => {
        const node = el("p", tone === "error" ? "browse-text browse-error" : "browse-text", text);
        markEnglishOnly(node, text);
        if (index === 0) {
            node.setAttribute("role", tone === "error" ? "alert" : "status");
        }
        return node;
    });
}

/** Loading, failure and empty pages: a title, a message and at least one button. */
export function statusView(name: string, title: string, texts: readonly string[], buttons: readonly FocusItem[], back: (() => void) | undefined, tone: "info" | "error" = "info"): View {
    return {
        name,
        content: [heading(title), ...lines(texts, tone), zoneNode("browse-actions", buttons)],
        zones: [{ id: "status", layout: "row", items: buttons }],
        focus: buttons[0] === undefined ? undefined : { zone: "status", key: buttons[0].key },
        back,
    };
}

export interface HomeHandlers {
    readonly expand: (section: HomeSection) => void;
    readonly canExpand?: (section: HomeSection) => boolean;
    /** The cards of a row of collections, in its order; without it such a row is left out. */
    readonly collectionCards?: (section: HomeSection, rowTitle: string) => FocusItem[];
    readonly search: () => void;
    readonly library: (library: UserLibrary) => void;
    readonly chooseProfile: () => void;
    /** Only Home itself removes cards from Continue Watching and Next Up ("Home is the only caller with a removal handler"). */
    readonly dismisses?: boolean;
}

/** SF Symbol play.rectangle.on.rectangle. */
const PLAY_RECTANGLES_ICON = '<svg viewBox="0 0 54 44" fill="none" stroke="currentColor" stroke-width="3" stroke-linejoin="round"><path d="M10 6.5h29a5 5 0 0 1 5 5"/><rect x="1.5" y="12.5" width="42.5" height="30" rx="5"/><path d="M18 21.5v12l10-6Z" fill="currentColor"/><path d="M17.5 1.5h29a5 5 0 0 1 5 5v22"/></svg>';

/**
 * Apple HomeSectionsMutation.removingDismissedItem: a dismissed card leaves the playback rows at once, and dismissing an
 * episode or series drops every card of that show from them; rows left empty go. Other rows keep the title.
 */
export function removingDismissed(sections: readonly HomeSection[], card: Pick<Card, "id" | "type" | "seriesId">): HomeSection[] {
    const series = card.type === "series" ? card.id : card.type === "episode" && card.seriesId !== undefined && card.seriesId !== "" ? card.seriesId : undefined;
    return sections.map(section => {
        const type = section.sectionType.toLowerCase();
        if (!(isContinueWatching(type) || type === "next_up")) return section;
        const items = section.items.filter(item => item.id !== card.id && (series === undefined || (item.id !== series && item.seriesId !== series)));
        return items.length === section.items.length ? section : { ...section, items };
    }).filter(hasCards);
}

/**
 * The rows a Not interested title leaves: the recommendation rows and the discovery rows the server filters (silo-apple
 * HomeSectionsMutation.notInterestedSectionTypes). Rows of what is new, in progress, saved or chosen keep it.
 */
const NOT_INTERESTED_ROW_TYPES: ReadonlySet<string> = new Set([
    "recommended_for_you", "because_you_watched", "similar_users_liked", "taste_match",
    "hidden_gems", "critically_acclaimed", "award_winners", "forgotten_favorites",
    "format_showcase", "editorial_spotlight", "seasonal_themed", "mood_collection",
    "trending_on_server", "most_watched", "trending_discover", "genre_roulette",
    "anniversaries", "short_watches",
]);

function withoutTitle<Row extends HomeSection>(sections: readonly Row[], id: string, rowTypes: ReadonlySet<string> | undefined): Row[] {
    return sections.map(section => {
        if (rowTypes !== undefined && !rowTypes.has(section.sectionType.toLowerCase())) return section;
        const items = section.items.filter(item => item.id !== id);
        return items.length === section.items.length ? section : { ...section, items };
    }).filter(hasCards);
}

/** The rows with this title's Not interested state set where a card carries one, so a card menu opened from retained rows offers the other action. */
export function withNotInterested<Row extends HomeSection>(sections: readonly Row[], id: string, marked: boolean): Row[] {
    return sections.map(section => section.items.some(item => item.id === id && item.notInterested !== undefined)
        ? { ...section, items: section.items.map(item => item.id === id && item.notInterested !== undefined ? { ...item, notInterested: marked } : item) }
        : section);
}

/** Home's rows without a title the profile just marked Not interested, once the server accepted the mark; the reread that follows leaves it out too. */
export function removingNotInterested<Row extends HomeSection>(sections: readonly Row[], id: string): Row[] {
    return withoutTitle(sections, id, NOT_INTERESTED_ROW_TYPES);
}

/** For You's rows are all live recommendation lists, which the server filters for marks, so a marked title leaves every one of them. */
export function removingNotInterestedFromAll<Row extends HomeSection>(sections: readonly Row[], id: string): Row[] {
    return withoutTitle(sections, id, undefined);
}

/** Apple HomeDismissal for a card in a Continue Watching or Next Up row (SectionRow.offersHomeDismissal); otherwise none. */
function homeDismissal(card: Card, row: string | undefined): HomeDismissal | undefined {
    if (row === undefined || !(isContinueWatching(row) || row.toLowerCase() === "next_up")) return undefined;
    if (card.progressUpdatedAt !== undefined && card.progressUpdatedAt !== "") return { surface: "continue_watching", progressUpdatedAt: card.progressUpdatedAt };
    if (card.seriesId !== undefined && card.seriesId !== "") return { surface: "next_up", seriesId: card.seriesId };
    return undefined;
}

/** Resume rows. Apple `ResolvedSection.isContinueWatchingSection`: the server type, not the title. */
function isContinueWatching(sectionType: string): boolean {
    const type = sectionType.toLowerCase();
    return type === "continue_watching" || type === "in_progress";
}

/**
 * Apple `ResolvedSection.showsWholeSection` (`SectionRow.swift`): only Continue Watching can tell it is
 * complete, because its `total_count` is the list's own size and the server fills the row to its limit.
 * A shorter row whose total is no more than it holds gets no Explore all card.
 */
function showsWholeSection(section: HomeSection): boolean {
    if (!isContinueWatching(section.sectionType) || section.totalCount === undefined) return false;
    const sentLimit = section.itemLimit !== undefined && section.itemLimit > 0 ? section.itemLimit : HOME_ROW_CARDS;
    return section.items.length < Math.min(HOME_ROW_CARDS, sentLimit) && section.totalCount <= section.items.length;
}

function isTvItem(type: Card["type"]): boolean {
    switch (type) {
        case "episode":
        case "series":
        case "season":
            return true;
        case "movie":
        case "audiobook":
        case "unknown":
            return false;
        default: {
            const exhaustive: never = type;
            return exhaustive;
        }
    }
}

/**
 * Apple `SectionRow.layout(for:)` on tvOS (`SectionRow.swift`). The server sends the row type and
 * items; it does not send a card shape. A type containing "next", and Continue Watching, are
 * stills. Any other row is a still only when it contains an episode and every browsable item is
 * TV, so one episode does not turn a shared movie row into stills. A row of only audiobooks is square,
 * checked after the still rows as on Apple.
 */
export function homeRowLayout(sectionType: string, cards: readonly Pick<Card, "type">[]): "poster" | "thumbnail" | "square" {
    const type = sectionType.toLowerCase();
    if (type.includes("next") || isContinueWatching(type)) return "thumbnail";
    if (cards.some(card => card.type === "episode") && cards.every(card => isTvItem(card.type))) return "thumbnail";
    if (cards.length > 0 && cards.every(card => card.type === "audiobook")) return "square";
    return "poster";
}

/** SectionRowLimit.cards caps each Home shelf without changing the server's order. */
export function homeRows(sections: readonly HomeSection[]): { section: HomeSection; continuing: boolean; layout: "poster" | "thumbnail" | "square"; cards: Card[] }[] {
    return sections.map(section => {
        const cards = section.items.filter(card => destinationOf(card) !== undefined).slice(0, HOME_ROW_CARDS);
        return { section, continuing: isContinueWatching(section.sectionType), layout: homeRowLayout(section.sectionType, cards), cards };
    });
}

/** A Home row's title in the shown language: the catalog's translation of the key the server sent, else its own text (`ResolvedSection.displayTitle`). */
export function sectionTitle(section: HomeSection): string {
    return serverText(section.title, section.titleKey, section.titleArgs);
}

export function homeView(libraries: readonly UserLibrary[], sections: readonly HomeSection[], context: ViewContext, handlers: HomeHandlers): View {
    const zones: Zone[] = [];
    const content: HTMLElement[] = [];
    const addRow = (section: HomeSection, rowTitle: string, cards: FocusItem[], continuing: boolean): void => {
        // Apple `focusSection`: Up and Down between these rows stay geometric, including a row already visited.
        zones.push({ id: `section:${section.id}`, layout: "row", spatial: true, items: cards });
        const block = el("section", "browse-section home-section");
        block.setAttribute("data-section", section.id);
        const title = el("h2", "browse-section-title", rowTitle);
        if (continuing) {
            const glyph = el("span", "home-row-glyph");
            glyph.setAttribute("aria-hidden", "true");
            title.prepend(glyph);
        }
        block.appendChild(title);
        block.appendChild(zoneNode("browse-row", cards));
        content.push(block);
    };
    // Server order is the profile's order; featured rows render as ordinary rows (Apple HomeViewModel).
    for (const { section, continuing, layout, cards: titles } of homeRows(sections)) {
        const rowTitle = sectionTitle(section);
        // A row of collections has no Explore all card: each collection is its own page.
        if (holdsCollections(section)) {
            const collections = handlers.collectionCards?.(section, rowTitle) ?? [];
            if (collections.length > 0) addRow(section, rowTitle, collections, false);
            continue;
        }
        // silo-apple 5afe0e71 TVSkylineSectionFeed.libraryId(of:): the page's library, else the one library the row names. Its Explore all page stays Home's.
        const libraryId = context.libraryId ?? section.libraryId;
        const cards = cardItems(titles, { ...context, ...(libraryId === undefined ? {} : { libraryId }), continueWatching: continuing, homeRow: section.sectionType, homeDismissals: handlers.dismisses === true, cardLayout: layout, homeCaptions: true, seriesYears: true, overlays: context.cardOverlays?.(), preview: (card) => context.preview?.(card, rowTitle, continuing, section.featured === true) });
        // A row of only books, podcasts or other media this client does not browse is left out.
        if (cards.length === 0) {
            continue;
        }
        if (!showsWholeSection(section) && handlers.canExpand?.(section) !== false) cards.push(exploreAllCard(rowTitle, `expand:${section.id}`, layout === "thumbnail", () => handlers.expand(section)));
        addRow(section, rowTitle, cards, continuing);
    }
    if (zones.length === 0 && handlers.dismisses === true) {
        // Apple HomeView: EmptyStateView under a page focus owner whose Up goes to the top bar.
        const empty = emptyStateOwner(translate("home.empty"), translate("home.emptyBody"), "home-empty", PLAY_RECTANGLES_ICON);
        content.push(empty.element);
        zones.push({ id: "empty", layout: "row", items: [empty] });
    } else if (zones.length === 0) {
        content.push(...lines(["There is nothing to watch on this profile yet."]));
    }
    const first = zones[0]?.items[0];
    return { name: "home", content, zones, focus: first === undefined ? { zone: "nav", key: "home" } : { zone: zones[0]?.id ?? "nav", key: first.key }, back: undefined };
}

export interface PagerState {
    readonly page: CatalogPage;
    /** Zero-based. */
    readonly index: number;
    readonly pageSize: number;
    readonly loading: boolean;
    readonly previous: () => void;
    readonly next: () => void;
}

/** One page of cards and the buttons that move between pages. */
export function pagedGrid(state: PagerState, context: ViewContext, columns = GRID_COLUMNS): { content: HTMLElement[]; zones: Zone[] } {
    const cards = cardItems(state.page.items, context).slice(0, state.pageSize);
    const pager: FocusItem[] = [];
    if (state.index > 0) {
        pager.push(actionButton("previous", "Previous page", state.previous));
    }
    if (state.page.nextCursor !== undefined) {
        pager.push(actionButton("next", "Next page", state.next));
    }
    const pages = Math.max(1, Math.ceil((state.page.total ?? state.page.items.length) / state.pageSize));
    const position = state.loading
        ? "Loading the page."
        : state.page.total === undefined ? `Page ${state.index + 1}` : `Page ${state.index + 1} of ${state.page.totalExact ? pages : `about ${pages}`}`;
    const status = el("p", "browse-text browse-page-status", position);
    status.setAttribute("role", "status");
    return {
        content: [zoneNode("browse-grid", cards), ...(cards.length === 0 && pager.length === 0 ? [] : [status]), zoneNode("browse-actions", pager)],
        zones: [
            { id: "grid", layout: "grid", columns, items: cards },
            { id: "pager", layout: "row", items: pager },
        ],
    };
}

export function libraryView(library: UserLibrary, grid: { content: HTMLElement[]; zones: Zone[] }, back: () => void, focusDefault: () => void): View {
    const empty = grid.zones[0]?.items.length === 0;
    const browse = actionButton("browse", "Browse", focusDefault);
    const pills = zoneNode("skyline-pills", [browse]);
    pills.appendChild(el("span", "skyline-scope", library.name));
    const content = [pills, ...(empty ? lines(["This library is empty."]) : []), ...grid.content];
    const zones: Zone[] = [{ id: "pills", layout: "row", items: [browse] }, ...grid.zones];
    if (zones.every((zone) => zone.items.length === 0)) {
        const escape = actionButton("back", translate("common.back"), back);
        content.push(zoneNode("browse-actions", [escape]));
        zones.push({ id: "status", layout: "row", items: [escape] });
    }
    const first = grid.zones[0]?.items[0];
    return { name: `library:${library.id}`, content, zones, focus: first === undefined ? undefined : { zone: "grid", key: first.key }, back };
}

export type SearchResults =
    | { readonly status: "idle" }
    | { readonly status: "searching" }
    | { readonly status: "failed"; readonly error: ShownError; readonly retry: () => void; readonly signIn: (() => void) | undefined }
    | { readonly status: "ready"; readonly query: string; readonly grid: { content: HTMLElement[]; zones: Zone[] } };

/** `head` ends with the field and is the same nodes on every render. */
export function searchView(head: readonly HTMLElement[], input: HTMLInputElement, results: SearchResults, back: () => void): View {
    const field: FocusItem = { key: "query", element: input };
    const content: HTMLElement[] = [...head];
    const zones: Zone[] = [{ id: "field", layout: "row", items: [field] }];
    switch (results.status) {
        case "idle":
            content.push(searchState(translate("search.initial"), translate("search.initialBodyPeople"), "search-prompt"));
            break;
        case "searching":
            content.push(searchLoading());
            break;
        case "failed": {
            // Search is a pushed page, so Back is available and a 403 or 404 offers Go Back (ErrorView.swift:77-97).
            const items = recoveryActions(
                results.error,
                actionButton("retry", translate("shell.errorView.tryAgain"), results.retry),
                actionButton("go-back", translate("player.goBack"), back),
                results.signIn === undefined ? undefined : actionButton("sign-in", translate("settings.accounts.signInAgain"), results.signIn),
            );
            const failure = searchState(errorHeadline(results.error), errorMessage(results.error), "search-failure");
            failure.setAttribute("role", "alert");
            failure.appendChild(zoneNode("browse-actions", items));
            content.push(failure);
            zones.push({ id: "status", layout: "column", items });
            break;
        }
        case "ready":
            if (results.grid.zones[0]?.items.length === 0) {
                content.push(searchState(translate("search.empty"), translate("search.emptyBody"), "search-empty"));
            }
            content.push(...results.grid.content);
            zones.push(...results.grid.zones);
    }
    return { name: "search", content, zones, focus: { zone: "field", key: "query" }, back };
}

export const FAILURE_ICON = '<svg viewBox="0 0 48 48"><path fill="currentColor" d="M20 5a4.6 4.6 0 0 1 8 0l19 33a4.6 4.6 0 0 1-4 7H5a4.6 4.6 0 0 1-4-7Z"/><path d="M24 16v12m0 7v1" stroke="#000" stroke-width="4" stroke-linecap="round"/></svg>';

export function searchLoading(): HTMLElement {
    const progress = el("div", "search-progress");
    progress.setAttribute("role", "status");
    progress.setAttribute("aria-label", translate("search.searchingAccessibility"));
    progress.appendChild(el("span", "search-progress-icon"));
    return progress;
}

/** Apple EmptyStateView under `tvPageFocusOwner`: a passive page that owns focus and is spoken as its title. */
export function emptyStateOwner(title: string, subtitle: string, key: string, iconMarkup: string): FocusItem {
    const page = searchState(title, subtitle, key, iconMarkup);
    page.tabIndex = -1;
    page.setAttribute("role", "status");
    page.setAttribute("aria-label", title);
    page.setAttribute("data-focus", key);
    return { key, element: page };
}

/** Apple EmptyStateView and ErrorView: an icon, a title and a line, sized by `className`. */
export function searchState(title: string, subtitle: string, className: string, iconMarkup?: string): HTMLElement {
    const state = el("div", `search-state ${className}`);
    const icon = el("span", "search-state-icon");
    icon.setAttribute("aria-hidden", "true");
    icon.innerHTML = iconMarkup ?? (className === "search-failure"
        ? FAILURE_ICON
        : '<svg viewBox="0 0 48 48" fill="none"><circle cx="20" cy="20" r="13" stroke="currentColor" stroke-width="4"/><path d="m30 30 12 12" stroke="currentColor" stroke-width="4" stroke-linecap="round"/></svg>');
    const heading = el("h2", "search-state-title", title);
    const description = el("p", "search-state-description", subtitle);
    // A server's detail or a note with no Apple key is English whatever the page is.
    markEnglishOnly(heading, title);
    markEnglishOnly(description, subtitle);
    state.append(icon, heading, description);
    return state;
}
