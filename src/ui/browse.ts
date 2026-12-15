// Native Movies and Series browsing for the active profile: Home, libraries, search and item
// pages, ending in a typed handoff to the player. Every read is profile-scoped through
// `session.call`, so the server applies the profile's restrictions and the session owns
// credentials and refresh.
//
// Ownership: browse draws only inside a container it appends to `root`. When the account or
// profile authority changes, it aborts its requests, drops its data and removes that container,
// and does nothing else: whoever reacts to the change (the profile screens) owns the root then.

import { type Clock, systemClock } from "../api/clock.ts";
import { ApiError } from "../api/errors.ts";
import { browseCache } from "../session/browseCache.ts";
import type { CatalogPage } from "../contracts/v2/catalog.ts";
import { NotificationBadge, NotificationsInbox } from "./notifications.ts";
import type { MediaRequest } from "../contracts/v2/requests.ts";
import type { ProfileSummary } from "../contracts/v2/wire.ts";
import { requestsView, type RequestsSource } from "./requests.ts";
import { createRequests } from "./requestsModule.ts";
import { RequestRecordMenu } from "./requestRecordMenu.ts";
import type { RequestSpec } from "../api/http.ts";
import { operations as apiOperations } from "../api/operations.ts";
import type { Audiobook } from "../contracts/v2/audiobooks.ts";
import { ShowAudiobooks, withoutAudiobookCards, withoutAudiobookItemCollections, withoutAudiobookRows } from "./audiobookPreference.ts";
import { boxSetOperations } from "../api/boxSetOperations.ts";
import { BoxSetRowState } from "./boxSetRow.ts";
import { ItemCollectionsRowState } from "./itemCollectionsRow.ts";
import { titlePageCapabilities, type TitleRowRead } from "./titleRowRead.ts";
import type { HomeSection, ItemDetail, SectionCollectionCard, UserLibrary } from "../contracts/v2/catalog.ts";
import { audiobookItemDetail, DetailsState } from "./detailsState.ts";
import { NotInterestedStore } from "./notInterestedStore.ts";
import { DescriptionTranslations } from "./descriptionTranslation.ts";
import { freshPlayPosition } from "./playbackPreparation.ts";
import { SeriesEpisodes } from "./seriesEpisodes.ts";
import { CardActions } from "./cardActions.ts";
import type { ConnectedServer } from "../session/core.ts";
import { SessionError } from "../session/session.ts";
import type { PublicStorage } from "../session/deviceIdentity.ts";
import type { TizenKeyManager } from "../session/secretStore.ts";
import { Skyline, type SkylineNowPlaying } from "./skyline.ts";
import { decodeImageCapabilities, detailArtworkQuery, episodeArtworkQuery, type ImageCapabilities, homeArtworkQuery } from "../contracts/v2/images.ts";
import { FocusHost, type FocusTarget, type Zone } from "./browseFocus.ts";
import { type Destination, type PlayRequest, applySeriesLine, artworkUrl, destinationOf, seriesLineFor, playChoices, visibleLibraries, withStartAudioLanguage } from "./browseModel.ts";
import { errorState, failureBody, failureState, failureText, hasData, newPages, newRoute, PAGE_SIZE, type Pages, type Route, routeView } from "./browseRoutes.ts";
import { browsableRows, shownRows } from "./recommendationsView.ts";
import { collectionRowPreview } from "./collectionCards.ts";
import { homeRows, removingDismissed, removingNotInterested, removingNotInterestedFromAll, withNotInterested, type ViewContext } from "./browseViews.ts";
import { HomeEnrichment } from "./homeEnrichment.ts";
import { el } from "./screen.ts";
import { discoveryState, libraryScope, librarySectionQuery, readDiscovery, readSections, type LibraryMode, type VideoScope } from "./libraryDiscovery.ts";
import { availablePersonalFilters, matchesPersonalFilter, personalEndCanReenter, readPersonalPage, resolvePersonalFilter, type PersonalFilter } from "./personalLists.ts";
import type { CatalogQueryRequest } from "../contracts/v2/discovery.ts";
import type { Arrival, FocusReader } from "./browseEnv.ts";
import type { BrowseSignal } from "./browseSignals.ts";
import { createBrowseStack } from "./browseStack.ts";
import { globalSearchView } from "./globalSearch.ts";
import { createPerson } from "./person.ts";
import { personFilmographyView } from "./personFilmography.ts";
import { createSearch } from "./search.ts";
import { mountSettings, type SettingsScreen } from "./settings.ts";
import { type DiagnosticsCategory, DiagnosticsCollector, type DiagnosticsScreen, type DiagnosticsSendResult } from "../diagnostics.ts";
import type { NavigationSource } from "../diagnosticsNavigation.ts";
import { signOutRemovesServer } from "./signOutConfirmation.ts";
import type { CardOverlayPrefs } from "./cardOverlays.ts";
import { PresentationSettings } from "./presentationSettings.ts";
import { ResolutionCap } from "./resolutionCap.ts";
import { EpisodeSpoilerPreferences, type EpisodeSpoilerSettings } from "./episodeSpoilers.ts";
import { themeAudioFormats, type ThemePlayback } from "../contracts/v2/themeMusic.ts";
import { ElementThemeOutput } from "./themeAudioOutput.ts";
import { ThemeMusicCenter, ThemeMusicController, createVolumeRamp, type ThemeAudioOutput, type ThemeMusicPage } from "./themeMusic.ts";
import { ThemeMusicPreferences } from "./themeMusicPreferences.ts";
import { applyLayoutDirection, clearLayoutDirection, documentIsRightToLeft } from "../i18n/direction.ts";
import { textLanguage } from "../i18n/translate.ts";
import { heldSelect } from "./selectRelease.ts";
import { AppLanguagePreferences } from "./appLanguagePreferences.ts";
import { NavigationSettings } from "./navigationSettings.ts";
import { cachedBranding } from "./brandingCache.ts";
import { getCalendar } from "../api/calendarOperations.ts";
import { CALENDAR_FILTER_KEY, calendarEventKeys, calendarState, calendarWeek, CalendarTimezoneError, deviceTimezone, localDateKey, shiftDay, storedCalendarFilter } from "./calendarState.ts";
import type { CalendarHandlers } from "./calendarView.ts";
import { isSectionRoute, SectionCatalog, type SectionRoute } from "./sectionCatalog.ts";
import { readSectionCatalog, type SectionSnapshot } from "./sectionCatalogState.ts";
import { BrowsePrefs, browseQuery, withValidSort } from "./libraryBrowse.ts";
import { stopFeed, waitForFeedEnd } from "./catalogFeed.ts";
import type { BrowseChange, DiscoveryState } from "./libraryDiscovery.ts";
import { shufflePick } from "../player/nextShuffle.ts";
import type { AudiobookPlayRequest } from "../player/audiobookController.ts";
import { PlayerSettingsFlusher, sessionPlayerSettingsTransport } from "../player/playerSettingsFlusher.ts";
import { StartupSettingsCache } from "../player/startupSettings.ts";
import { StillWatchingPreference } from "../player/stillWatchingGuard.ts";
import type { ShuffleCapability } from "../contracts/v2/shuffle.ts";
import { avatarReference, avatarText } from "./profilePicker.ts";
import { ExperimentalFeatures } from "../session/experimentalFeatures.ts";
import { WatchPartyHub, watchPartyApi } from "./watchPartyHub.ts";
import type { WatchPartyPlaybackContext } from "../player/watchPartySync.ts";
import { samePlaybackContext } from "../player/watchPartySync.ts";
import { translate } from "../i18n/translate.ts";
import { watchPartyScreen } from "./watchParty.ts";
import type { MediaChoice } from "./watchPartyChoice.ts";
import { HomeRealtimeCoordinator, type HomeRealtimeRefreshRequest } from "./homeRealtime.ts";
import type { RoomSocketFactory } from "./watchPartySocket.ts";

export type { PlayRequest } from "./browseModel.ts";

export interface BrowseOptions {
    /** Signed in, with a profile selected (and its PIN verified when it has one). */
    readonly server: ConnectedServer;
    /** Browse hides itself and ignores keys until `resumeAfterPlayback`. */
    readonly onPlay: (request: PlayRequest) => void;
    readonly onPlayAudiobook?: (request: AudiobookPlayRequest) => void;
    /** App-wide synchronized Watch Party player lifecycle. */
    readonly onWatchPartyContext?: (context: WatchPartyPlaybackContext | undefined, hub: WatchPartyHub) => void;
    /** The person asked for the profile screens; browse has already removed itself. */
    readonly onChooseProfile: () => void;
    /** Opens profile creation for the open account. */
    readonly onAddProfile?: (back: () => void) => void;
    readonly onSignOut?: () => void;
    readonly onSwitchServer?: (back: () => void) => void;
    readonly onAccounts?: (back: () => void) => void;
    readonly profileName?: string;
    readonly profileAvatarUrl?: string;
    readonly profileAvatarText?: string;
    readonly clock?: Clock;
    readonly diagnostics?: DiagnosticsCollector;
    readonly sendDiagnostics?: (collector: DiagnosticsCollector, signal: AbortSignal, category?: DiagnosticsCategory) => Promise<DiagnosticsSendResult>;
    readonly publicStorage?: PublicStorage;
    /** Protected storage for the Home and For You snapshot artwork, which is signed. */
    readonly keyManager?: TizenKeyManager;
    /** Replaces the `<audio>` element behind theme music. For tests. */
    readonly themeOutput?: (grant: ThemePlayback) => ThemeAudioOutput;
    /** Shows audiobooks: the Audiobooks tab and its Settings, filters, and cards. The Samsung TV app leaves it off, so its audiobook code stays unreachable. */
    readonly allowAudiobooks?: boolean;
    /** Replaces the WebSocket constructor behind live Home events. For tests. */
    readonly eventsSocket?: RoomSocketFactory;
    /** Reports app-owned modal overlays mounted outside Browse (Exit, Accounts, Add Profile). */
    readonly isExternalOverlayOpen?: () => boolean;
}

export interface Browse {
    /** Shows browse again where it was, after the player closes, and refreshes what it shows. */
    resumeAfterPlayback(): void;
    /** Invalidates catalog cache and refreshes visible routes after background audio ends without unhiding over Settings or playback. */
    refreshAfterBackgroundPlayback(): void;
    /** Updates the top-bar profile chrome without remounting painted content. */
    updateProfile(profile: Pick<ProfileSummary, "name" | "avatarUrl" | "avatar">): void;
    /** Opens an in-browse destination (for tests). */
    open(destination: Destination): void;
    /** Sets active audiobook audio state so Detail theme music stays suppressed until audio stops. */
    setAudiobookActive(active: boolean): void;
    /** Updates the minimized audiobook Now Playing shortcut in the Skyline bar. */
    setAudiobookNowPlaying(state: SkylineNowPlaying | undefined): void;
    /** Hides browse cleanly and invokes `onOpen` to present the full audiobook player overlay. */
    enterAudiobookOverlay(onOpen: () => void): void;
    /** Removes browse and its container; nothing else in `root` is touched. */
    destroy(): void;
    /** The profile spoiler switches playback uses for Up Next. */
    spoilers(): EpisodeSpoilerSettings;
    /** The profile's Resolution cap, which ranks the files that next-episode, On Deck and shuffle picks start. */
    resolutionCap(): Pick<ResolutionCap, "quality" | "ready">;
    /** Shared debounced, retried writer for player device settings (#810). */
    playerSettings(): PlayerSettingsFlusher;
    /** The last full startup settings read, which a repeat Play within 5 minutes reuses (silo-apple e7a40904). */
    startupSettings(): StartupSettingsCache;
    /** Local Still Watching threshold for the active profile (#796). */
    stillWatchingThreshold(): number;
    /** Active Watch Party hub when enabled/created. */
    watchPartyHub(): WatchPartyHub | undefined;
    /** Prepares Browse and any open menus for Watch Party playback takeover. */
    enterWatchPartyPlayback(): void;
    /** Notifies Browse that an external app-level overlay (such as the Exit dialog) closed. */
    notifyOverlayClosed(): void;
}

/** SearchViewModel.onQueryChanged and RequestSearchSectionViewModel.onQueryChanged both wait 300 ms. */
/** app/index.html lays the page out at 1920 x 1080. */
const PAGE_HEIGHT = 1080;
/**
 * The S95C keyboard leaves 568 px; while it closes the page reads 1079 for about 0.75 s (#536). Halfway between the
 * open and closed heights (824 px) counts as up, so the closing frames keep the normal layout.
 */
const KEYBOARD_UP_HEIGHT = (568 + PAGE_HEIGHT) / 2;
/** SectionRowLimit.cards (silo-apple SectionRowLimit.swift:6). */
const HOME_SECTION_CARDS = 20;

/** The server refused `item_limit` as an unknown query parameter (SectionRowLimit.swift:32). */
function unsupportedHomeItemLimit(error: unknown): boolean {
    return error instanceof ApiError && error.failure.kind === "problem" && error.status === 422
        && error.failure.problem.errors.some(item => item.location === "query.item_limit" && item.code === "unknown_parameter");
}

/**
 * Last libraries that painted the bar for one profile. Browse is removed when
 * the profile changes, so this is Apple's per-profile snapshot: `loadLibraries`
 * clears the bar when the authority changes (`TVMainTabView.swift:1008-1014`),
 * `clearPerProfileCaches` drops the in-memory `user:` list, and a failed fetch
 * keeps only what was reseeded for the profile that is current now
 * (`TVMainTabView.swift:1018-1036`). Another profile's libraries are never read
 * from here.
 */
const rememberedLibraryTabs = new Map<string, UserLibrary[]>();

/** Longest an episode read waits for the image-capability probe before asking for the one-size still. */
const EPISODE_PROBE_WAIT_MILLISECONDS = 2000;

/** The diagnostics screen a route belongs to: Details covers items, seasons and box sets. */
function diagnosticsScreen(kind: Route["kind"] | undefined): DiagnosticsScreen | undefined {
    switch (kind) {
        case "item": case "season": case "boxSet": return "details";
        case "homeSection": case "resume": return "home";
        case "libraryResults": return "library";
        default: return kind;
    }
}

export function mountBrowse(root: HTMLElement, options: BrowseOptions): Browse {
    const server = options.server;
    const session = server.session;
    if (session.activeProfile === undefined) {
        throw new Error("mountBrowse needs a selected profile");
    }
    const allowAudiobooks = options.allowAudiobooks === true;
    let knownLibrariesLoaded = false;
    let knownAudiobookLibraryIds: ReadonlySet<string> = new Set();
    const librariesKnown = (): boolean => knownLibrariesLoaded || cache?.peek(apiOperations.listUserLibraries()) !== undefined;
    const audiobookLibraryIds = (): ReadonlySet<string> => {
        const ids = new Set(knownAudiobookLibraryIds);
        for (const list of [pendingHomeLibraries, home?.kind === "home" ? home.data?.libraries : undefined, cache?.peek(apiOperations.listUserLibraries())]) {
            if (list === undefined) continue;
            for (const library of list) if (library.type === "audiobooks") ids.add(library.id);
        }
        return ids;
    };
    const pendingHomeSections = new WeakMap<Route, HomeSection[]>();
    const filterHomeSections = (route: Route, sections: HomeSection[]): HomeSection[] => {
        if (allowAudiobooks) return sections;
        if (!librariesKnown()) {
            pendingHomeSections.set(route, sections);
            return withoutAudiobookRows(sections, audiobookLibraryIds(), true);
        }
        pendingHomeSections.delete(route);
        return withoutAudiobookRows(sections, audiobookLibraryIds(), false);
    };
    const sectionsChanged = <S extends HomeSection>(prev: readonly S[], next: readonly S[]): boolean =>
        next.length !== prev.length || next.some((section, index) => section !== prev[index]);
    const hideAudiobooks = <T>(spec: RequestSpec<T>, strip: (value: T) => T): RequestSpec<T> => allowAudiobooks ? spec : { ...spec, decode: raw => strip(spec.decode(raw)) };
    // Catalog reads below go through these specs, so a hidden audiobook card or audiobook-library collection never reaches a row, grid or cache peek; the cache keeps the raw answer.
    const operations: typeof apiOperations = allowAudiobooks ? apiOperations : {
        ...apiOperations,
        listHomeSections: (...args) => hideAudiobooks(apiOperations.listHomeSections(...args), sections => withoutAudiobookRows(sections, audiobookLibraryIds())),
        recommendations: (...args) => hideAudiobooks(apiOperations.recommendations(...args), withoutAudiobookRows),
        queryCatalogItems: (...args) => hideAudiobooks(apiOperations.queryCatalogItems(...args), withoutAudiobookCards),
    };
    let profileName = options.profileName ?? "Profiles";
    let profileAvatarUrl = options.profileAvatarUrl;
    let profileAvatarText = options.profileAvatarText;
    const clock = options.clock ?? systemClock;
    const cache = browseCache(options.publicStorage, [server.server.serverId, session.account?.id ?? "", session.activeProfile.id], session.authoritySignal, options.keyManager);
    // Route reads already discard through cache.read. Card menus, episode owners and
    // other session.call readers do not, so a 403 or 404 from any of them drops the
    // title here too. A transport failure is not a refusal and leaves the cache.
    const originalCall = session.call;
    const call = originalCall.bind(session);
    const wrappedCall = ((spec: Parameters<typeof session.call>[0]) => call(spec).then((value) => value, (error: unknown) => {
        if (error instanceof ApiError && (error.status === 403 || error.status === 404) && refusedCatalogPath(spec.path)) cache.discard(spec);
        throw error;
    })) as typeof session.call;
    session.call = wrappedCall;
    const cachedDetailOwners = new WeakSet<DetailsState>();
    const visitedDetails = new Map<string, DetailsState>();
    const deferredDetails = new WeakSet<Route>();
    let cancelOfflineRefresh = (): void => {};
    let offlineRefreshRoute: Route | undefined;
    let offlineRefreshAt: number | undefined;
    const translations = new DescriptionTranslations(session, clock);
    // Details ranks versions by this cap, so a late answer repaints the Details on screen.
    const resolutionCap = new ResolutionCap(session, () => {
        const current = top();
        if (!torn && !playing && (current?.kind === "item" || current?.kind === "season") && current.data?.details !== undefined) render(host.focused());
    });
    const container = el("div", "browse");
    root.appendChild(container);
    const host = new FocusHost(container);
    const sectionCatalogs = new WeakMap<SectionRoute, SectionCatalog>();
    let activeSection: SectionCatalog | undefined;
    let activeBrowse: Pages | undefined;
    let activePersonal: object | undefined;
    const personalSnapshots = new WeakMap<Extract<Route, { kind: "personal" }>, SectionSnapshot>();
    // Without allowAudiobooks the stored `nav.show_audiobooks` choice is never read, so no earlier opt-in brings the tab back.
    const showAudiobooks = allowAudiobooks ? new ShowAudiobooks(options.publicStorage, `silo.nav.showAudiobooks:${JSON.stringify([server.server.serverId, session.account?.id ?? "", session.activeProfile.id])}`) : undefined;
    const stillWatching = new StillWatchingPreference(options.publicStorage, `silo.player.stillWatchingThreshold:${JSON.stringify([server.server.serverId, session.account?.id ?? "", session.activeProfile.id])}`);
    const playerScope = (): string => JSON.stringify([server.server.serverId, session.account?.id ?? "", session.activeProfile?.id ?? ""]);
    const playerSettings = new PlayerSettingsFlusher(sessionPlayerSettingsTransport(session), clock, {
        scopeId: playerScope,
        signal: () => session.authoritySignal,
        ...(options.publicStorage === undefined ? {} : { storage: options.publicStorage }),
    });
    const startupSettings = new StartupSettingsCache(clock, playerScope, playerSettings);
    const browsePrefs = new BrowsePrefs(options.publicStorage, `silo.browse:${JSON.stringify([server.server.serverId, session.activeProfile.id])}`);
    const navigation = new NavigationSettings((spec, signal) => session.call({ ...spec, profileScoped: true, signal }), () => {
        if (torn) return;
        const focus = host.focused();
        shell.setMenu(navigation.value);
        render(focus);
    });
    const sectionCatalog = (route: SectionRoute): SectionCatalog => {
        let catalog = sectionCatalogs.get(route);
        if (catalog === undefined) { catalog = new SectionCatalog(); sectionCatalogs.set(route, catalog); }
        return catalog;
    };
    // Title art and poster badges: Home renders at once and redraws as each answer lands.
    const presentation = new PresentationSettings(session, () => {
        if (torn) return;
        const titleArtChanged = shownTitleArt !== presentation.showsTitleArt;
        if (titleArtChanged) { shownTitleArt = presentation.showsTitleArt; shell.repaint(); }
        const resized = shownScale !== presentation.posterScale;
        if (resized) { shownScale = presentation.posterScale; applyCardSize(); }
        const current = top();
        if (!playing && current !== undefined && (current.kind === "home" || current.kind === "for_you" || current.kind === "personal" || current.kind === "search" || current.kind === "person" || isSectionRoute(current) || current.kind === "libraryResults" || (current.kind === "library" && (current.discovery?.mode === "Browse" || current.discovery?.mode === "Recommended" || current.discovery?.mode === "Collections"))) && (resized || shownOverlays !== presentation.cardOverlays)) {
            shownOverlays = presentation.cardOverlays;
            render(host.focused());
            if (resized) host.revealFocused();
        // Apple's store is observed, so an open Details or season page follows a new answer (silo-apple 3651342 TitleArtPreferences.swift:186-188).
        } else if (titleArtChanged && !playing && (current?.kind === "item" || current?.kind === "season")) render(host.focused());
    }, options.publicStorage, `silo.titleArt:${JSON.stringify([server.server.serverId, session.activeProfile.id])}`);
    let shownTitleArt = presentation.showsTitleArt;
    let shownScale = presentation.posterScale;
    const applyCardSize = (): void => {
        const scale = presentation.posterScale;
        container.style.setProperty("--poster-scale", String(scale));
    };
    applyCardSize();
    let shownOverlays: CardOverlayPrefs | undefined = presentation.cardOverlays;
    let episodeSpoilers: EpisodeSpoilerPreferences | undefined;
    const previews = new WeakMap<Route, () => void>();
    const context: ViewContext = { baseUrl: server.server.http.base.baseUrl, ownerName: creator => creator === undefined || creator === session.activeProfile?.id ? undefined : ownerNames?.get(creator), titleArt: () => presentation.showsTitleArt, cardOverlays: () => presentation.cardOverlays, posterScale: () => presentation.posterScale, spoilers: () => episodeSpoilers?.settings ?? { hidesImages: false, hidesOverviews: false }, savedFileOverlay: card => homeDetails.savedFile(card)?.overlay, open: (destination) => open(destination), preview: (card, row, continuing, featured, title) => {
        const current = top();
        const preview = (): void => {
            // The read is armed first, so a row change the marquee reports during preview starts this card's read.
            if (enrichedScene()) { if (title === false) homeDetails.leave(); else homeDetails.rest(card, continuing === true); }
            shell.preview(card, row, continuing ?? false, featured === true);
        };
        if (current !== undefined) previews.set(current, preview);
        preview();
    }, resume: (id, title, line) => {
        if (!torn && !playing && top()?.kind !== "resume") push(newRoute({ kind: "resume", id, title, ...(line === undefined ? {} : { seriesLine: line }) }));
    }, playEpisode: (id, title, startOver, selection) => {
        const current = top();
        if ((current?.kind === "item" || current?.kind === "season") && current.data?.details?.episodePreferencesBlocked) return;
        if (!torn && !playing && current?.kind !== "resume") {
            const seriesLine = current === undefined ? undefined : seriesLineFor([...browseStack.entries()], current, id);
            push(newRoute({ kind: "resume", id, title, episode: true, startOver: startOver === true, ...(selection === undefined ? {} : { selection }), ...(seriesLine === undefined ? {} : { seriesLine }) }));
        }
    }, quickActions: (card, options) => {
        const current = top();
        if (current === undefined || torn || playing || cardActions.active) return;
        shuffleGeneration++;
        activeSection?.stop();
        if (activeBrowse !== undefined) stopFeed(activeBrowse);
        if (activePersonal !== undefined) stopFeed(activePersonal);
        foreground.abort();
        if (current.kind === "homeSection" || current.kind === "personal") current.pendingIndex = undefined;
        menuOrigin = { route: current, focus: host.focused() };
        cardActions.open(card, options);
    }, watchParty: {
        offered: () => {
            if (!watchPartyOffered) return false;
            const room = watchPartyHub?.state.room;
            if (room === undefined) return true;
            return room.phase === "lobby" || (room.selfCanManageRoom && room.selectionMode === "host_pick");
        },
        label: () => {
            const room = watchPartyHub?.state.room;
            if (room === undefined) return translate("watchParty.entry.watchParty");
            return translate(room.selfCanManageRoom && room.selectionMode === "host_pick" ? "watchParty.entry.watchParty" : "watchParty.entry.suggest");
        },
        open: choice => openWatchParty(choice),
    } };
    const input = el("input", "browse-input");
    input.id = "browse-search";
    input.type = "search";
    // The field aligns by what is typed, as Apple TV's does: Latin text such as a title reads left to right in Arabic, an empty field takes the layout's direction.
    input.dir = "auto";
    input.spellcheck = false;
    input.autocomplete = "off";
    input.placeholder = translate("search.fieldPrompt.video");
    input.setAttribute("data-focus", "query");
    const searchLabel = el("label", "browse-label", input.placeholder);
    searchLabel.htmlFor = input.id;
    // Kept across renders so the field, and the TV keyboard open on it, are never detached.
    const searchField = el("div", "search-field");
    const searchIcon = el("span", "search-field-icon");
    searchIcon.setAttribute("aria-hidden", "true");
    searchIcon.innerHTML = '<svg viewBox="0 0 48 48" fill="none"><circle cx="20" cy="20" r="15" stroke="currentColor" stroke-width="5"/><path d="m31 31 12 12" stroke="currentColor" stroke-width="6" stroke-linecap="round"/></svg>';
    searchField.append(searchIcon, input);
    // The Samsung keyboard shrinks only the visual viewport (to 568 px on the S95C); the layout viewport and media queries keep 1080.
    // The visual viewport is never taller than the layout one, so this also catches a keyboard that shrinks both.
    const keyboardUp = (): void => {
        container.classList.toggle("search-keyboard-up", (window.visualViewport?.height ?? window.innerHeight) <= KEYBOARD_UP_HEIGHT);
    };
    window.visualViewport?.addEventListener("resize", keyboardUp);
    window.addEventListener("resize", keyboardUp);
    keyboardUp();
    // Apple hides Search's navigation bar (SearchView.swift:65-69); the title stays only as the page's hidden heading.
    const searchTitle = el("h1", "browse-title", translate("search.title"));
    const searchHead = [searchTitle, searchLabel, searchField];

    const home = newRoute({ kind: "home", data: undefined });
    const seriesSeasons = new Map<string, number>();
    /** Series whose page was in the stack at a watched change: their next landed read picks the season again, as Apple's refreshed cached page does. */
    const repickSeasons = new Set<string>();
    /** The last 20 Details visits, in order, including ones a change dropped from `visitedDetails` (ItemDetailCache.swift:34). */
    const visitOrder = new Set<string>();
    const isHubRoot = (route: Route | undefined): route is Extract<Route, { kind: "requests" }> => route?.kind === "requests" && route.page.root;
    const isPersonalRoot = (route: Route): boolean => (route.kind === "personal" && route.source !== "history") || isHubRoot(route) || route.kind === "watchParty";
    const tabFocus = (current: Route): FocusTarget => ({ zone: "nav", key: current.kind === "library" ? (current.library.type === "music" ? "music" : current.library.type === "audiobooks" ? "audiobooks" : current.library.type === "series" ? "series" : "movies") : current.kind === "personal" ? current.anchor ?? "profiles" : current.kind === "requests" || current.kind === "watchParty" ? current.anchor ?? "home" : current.kind });
    const markEntryStale = (entry: Route): void => {
        entry.stale = true;
        if (entry.kind === "person") entry.person.markStale();
        else if (entry.kind === "search") entry.search.markStale();
        else if (entry.kind === "requests") entry.page.markStale();
    };
    const deliverSignal = (entry: Route, signal: BrowseSignal, visible: boolean, inStack: boolean): void => {
        switch (signal.kind) {
            case "catalog.changed":
                markEntryStale(entry);
                return;
            case "playback.resumed":
                if (inStack) markEntryStale(entry);
                else if (entry.kind === "calendar") entry.stale = true;
                return;
            case "title.personal":
                if (entry.kind === "audiobook") entry.stale = true;
                if (entry.kind === "calendar" || (entry.kind === "library" && entry.discovery?.mode === "Browse")) entry.stale = true;
                return;
            case "title.watched":
                if (entry === signal.source) { entry.stale = true; return; }
                if (entry.kind === "home" || entry.kind === "for_you" || isSectionRoute(entry) || entry.kind === "calendar" || (entry.kind === "library" && entry.discovery?.mode === "Browse")) entry.stale = true;
                if (entry.kind === "audiobook" && entry.id === signal.id) entry.stale = true;
                if (entry.kind === "season" && entry.seriesId === signal.seriesId && (signal.type !== "season" || entry.seasonNumber === signal.seasonNumber)) entry.stale = true;
                if (entry.kind === "item") {
                    const covered = entry.data?.detail;
                    const affectedEpisode = covered?.type === "episode" && signal.seriesId !== undefined && covered.seriesId === signal.seriesId
                        && (signal.type === "series" || (signal.type === "season" && signal.seasonNumber !== undefined && covered.seasonNumber === signal.seasonNumber));
                    if (entry.id === signal.id || entry.id === signal.seriesId || affectedEpisode) entry.stale = true;
                }
                return;
            case "title.notInterested":
                if (entry.kind === "home" && entry.data !== undefined) {
                    entry.data.sections = withNotInterested(entry.data.sections, signal.id, signal.marked);
                    if (signal.marked) entry.data.sections = removingNotInterested(entry.data.sections, signal.id);
                    const pending = pendingHomeSections.get(entry);
                    if (pending !== undefined) {
                        const updated = withNotInterested(pending, signal.id, signal.marked);
                        pendingHomeSections.set(entry, signal.marked ? removingNotInterested(updated, signal.id) : updated);
                    }
                } else if (entry.kind === "for_you" && entry.data !== undefined) {
                    entry.data = withNotInterested(entry.data, signal.id, signal.marked);
                    if (signal.marked) entry.data = removingNotInterestedFromAll(entry.data, signal.id);
                }
                if (entry !== signal.current) markEntryStale(entry);
                return;
            case "title.notInterestedMarked":
                if (entry.kind === "home" && entry.data !== undefined) {
                    entry.data.sections = removingNotInterested(entry.data.sections, signal.id);
                    const pending = pendingHomeSections.get(entry);
                    if (pending !== undefined) pendingHomeSections.set(entry, removingNotInterested(pending, signal.id));
                } else if (entry.kind === "for_you" && entry.data !== undefined) entry.data = removingNotInterestedFromAll(entry.data, signal.id);
                return;
            case "title.dismissed":
                if (entry.kind === "home" && entry.data !== undefined) {
                    entry.data.sections = removingDismissed(entry.data.sections, signal);
                    const pending = pendingHomeSections.get(entry);
                    if (pending !== undefined) pendingHomeSections.set(entry, removingDismissed(pending, signal));
                }
                return;
            case "requests.capability":
                if (entry.kind === "search") entry.search.onSignal?.(signal, visible);
                return;
            case "requests.changed":
                if (entry.kind === "requests") { entry.stale = true; entry.page.onSignal?.(signal, visible); }
                else if (entry.kind === "search") entry.search.onSignal?.(signal, visible);
                return;
        }
    };
    const browseStack = createBrowseStack<Route>({
        session,
        home,
        clock,
        adapter: {
            hasData,
            admissible: route => route.kind === "requests" ? route.page.admissible() : route.kind !== "notifications" || notifications.enabled,
            isRoot: route => isHubRoot(route),
            isPersonalRoot,
            isProfileMenu: route => isHubRoot(route) || route.kind === "personal" || route.kind === "watchParty",
            tabFocus,
            onBeforeCover: (current, _next, action) => {
                if (action === "push") {
                    shuffleGeneration++;
                    const panel = (current.kind === "item" || current.kind === "season") ? current.data?.details?.panel : undefined;
                    // Capture before stopDetails clears fetching so Back reloads and restores observation.
                    const trailerFetchInFlight = current.kind === "item" && current.data?.details?.trailers.fetching === true;
                    current.focus = panel === undefined ? host.focused() : { zone: "actions", key: panel };
                    if (current.kind === "homeSection") current.pendingIndex = undefined;
                    if (current.kind === "boxSet" || trailerFetchInFlight) current.stale = true;
                } else if (action === "replace") {
                    shuffleGeneration++;
                }
            },
            onBeforeReveal: (current, active) => {
                if (current.kind === "personal" || current.kind === "calendar") {
                    if (current.kind === "personal") current.pendingIndex = undefined;
                    current.stale = true;
                }
                if (current.kind === "item" && current.data?.details?.series !== undefined && (active.kind === "season" || (active.kind === "item" && active.data?.detail.type === "episode"))) {
                    const details = current.data.details, series = details.series;
                    details.focusedEpisodeId = undefined;
                    if (series !== undefined) { series.selectionOwnsHero = false; series.focusSelectedEpisode = false; }
                    current.focus = { zone: "actions", key: "next-episode" };
                    // Details visits are keyed per presentation; a remembered season card would otherwise beat a Play that is not ready yet.
                    const visit = detailVisits.get(current);
                    if (visit !== undefined) host.forgetPresentation(visit);
                }
            },
            cover: () => stopDetails(),
            retire: route => retireRoute(route),
            arrive: (route, why, focus, enter) => {
                showRoute(route, focus, why);
                if (enter && hasData(route)) host.focusDefault();
            },
            deliverSignal,
        },
        onDispose: () => teardown(),
    });
    const foreground = browseStack.foreground;
    const focusReader: FocusReader = { inputRevision: () => inputRevision, focused: () => host.focused() };
    let homeLibraries: AbortController | undefined;
    let cancelCalendarDay: () => void = () => undefined;
    let playing = false;
    let torn = false;
    let detailWork: DetailsState | undefined;
    let settingsScreen: SettingsScreen | undefined;
    let homeRealtime: HomeRealtimeCoordinator | undefined;
    let homeLoadInFlight = false;
    let homeLoadToken = 0;
    let homeAccessToken = 0;
    let pendingHomeRefusal: {
        readonly error: ApiError;
        readonly libraries: { readonly all: UserLibrary[]; readonly visible: UserLibrary[] } | undefined;
    } | undefined;
    const isDocumentVisible = (): boolean => !document.hidden && document.visibilityState === "visible";
    let calendarLibrariesStale = false;
    let homeLibrariesFailed = false;
    let homeLibrariesNeedForeground = false;
    let retryHomeLibraries: (() => void) | undefined;
    let menuOrigin: { route: Route; focus: FocusTarget | undefined } | undefined;
    const discardVisitedDetails = (id: string): boolean => {
        if (detailWork?.detail.id === id) { detailWork.stop(); detailWork = undefined; }
        cache.discard(operations.getCatalogItem(id));
        cache.discard(operations.getAudiobook(id));
        cache.discard(operations.listSeriesSeasons(id));
        return visitedDetails.delete(id);
    };
    // The one per-title Not interested record of this session, used by the card menu and the title page, which each subscribe to its answers while shown.
    const notInterestedStore = new NotInterestedStore();
    /** The store's stamp when each route's latest read began; a write answered since is not undone by that read. */
    const readStamps = new WeakMap<Route, number>();
    /** A Not interested change the server accepted from a title page: retained cards read the new state, a new mark leaves the rows that suggest it, and the cached reads and covered routes are read again. */
    const noteNotInterested = (id: string, marked: boolean): void => {
        const current = top();
        browseStack.publish({ kind: "title.notInterested", id, marked, current });
        cache.invalidate();
        // The answer can land after Back has shown Home again: its cards were built from the rows before the change.
        if (!torn && !playing && !cardActions.active && settingsScreen === undefined && (current?.kind === "home" || current?.kind === "for_you")) showRoute(current, host.focused());
    };
    const personalPending = (): boolean => detailWork?.pending === true || cardActions.pending;
    const cardActions = new CardActions(container, session, notInterestedStore, {
        applied: (id, watched) => {
            visitedDetails.delete(id);
            // MediaCardWatchedSync.swift:15 refreshes Apple's cached page, which picks its season again; favorites keep it.
            if (watched) {
                seriesSeasons.delete(id);
                if (browseStack.entries().some(entry => entry.kind === "item" && entry.id === id && entry.data?.details !== undefined)) repickSeasons.add(id);
            }
            cache.invalidate();
            // Delivery may be uncertain; retained roots must reread even after a failed change.
            browseStack.publish({ kind: "catalog.changed" });
            // HomeViewModel reloads its rows after each change; a menu or alert still open rereads when it closes.
            const current = top();
            if (!torn && !playing && !cardActions.active && settingsScreen === undefined && current !== undefined) showRoute(current, host.focused());
        },
        dismissed: card => {
            browseStack.publish({ kind: "title.dismissed", id: card.id, type: card.type, seriesId: card.seriesId });
        },
        markedNotInterested: card => browseStack.publish({ kind: "title.notInterestedMarked", id: card.id }),
        opened: () => {
            const current = top();
            if (current === undefined) return;
            menuOrigin ??= { route: current, focus: host.focused() };
        },
        closed: () => {
            const origin = menuOrigin;
            menuOrigin = undefined;
            if (!torn && !playing && origin !== undefined && top() === origin.route) {
                if (origin.route === home && pendingHomeRefusal !== undefined && !isHomeOverlayOpen()) {
                    notifyHomeOverlayClosed();
                    return;
                }
                origin.route.focus = origin.focus;
                showRoute(origin.route, origin.focus);
                render(origin.focus);
            }
            notifyHomeOverlayClosed();
        },
        pendingElsewhere: () => detailWork?.pending === true,
        canAlert: () => !torn && !playing && settingsScreen === undefined && !requestMenu.active,
    });
    const requestMenu = new RequestRecordMenu();
    const stopDetails = (): void => {
        if (detailWork !== undefined) {
            const id = detailWork.detail.id;
            visitedDetails.delete(id);
            visitedDetails.set(id, detailWork);
            // TVItemDetailView.swift:166-170: Apple's cached page keeps its season however the visit ends.
            const season = detailWork.series?.seasonNumber;
            if (season !== undefined && !repickSeasons.has(id)) seriesSeasons.set(id, season);
            // ItemDetailCache.swift:34: the page and its season leave after 20 others; a Favorite change does not reset that count.
            visitOrder.delete(id);
            visitOrder.add(id);
            if (visitOrder.size > 20) { const evicted = visitOrder.values().next().value!; visitOrder.delete(evicted); visitedDetails.delete(evicted); seriesSeasons.delete(evicted); }
        }
        detailWork?.stop(); detailWork = undefined;
        const active = top();
        if (active?.kind === "person") active.person.cover();
        else if (active?.kind === "search") active.search.cover();
        else if (active?.kind === "notifications") active.inbox.cover();
        else if (active?.kind === "requests") active.page.cover();
        for (const row of titleRowWork) row.stop();
        titleRowWork = [];
    };
    let titleRowWork: TitleRowRead<unknown>[] = [];
    const titlePage = titlePageCapabilities(() => session.call({ ...operations.getCatalogSearchCapabilities(), profileScoped: true }));
    let inputRevision = 0;
    /** Keys, pointer presses and focus moves; a Details change with none since the last render is an async answer. */
    let interactions = 0;
    let renderedInteractions = 0;
    /** One Details repaint per frame for answers that arrive together; SwiftUI likewise commits once per frame. */
    let detailsPaint: { current: Route; frame: number } | undefined;
    const flushDetailsPaint = (): void => {
        if (detailsPaint === undefined) return;
        const { current, frame } = detailsPaint;
        cancelAnimationFrame(frame);
        detailsPaint = undefined;
        paintDetails(current);
    };
    const recordInput = (): void => { inputRevision++; interactions++; };
    // A key acts on the screen the last answers drew, as it did when each answer repainted at once.
    // A pointer press does not: repainting between its down and up would drop the click.
    const recordKey = (): void => { flushDetailsPaint(); recordInput(); };
    const recordFocus = (): void => { interactions++; };
    document.addEventListener("keydown", recordKey, true);
    document.addEventListener("pointerdown", recordInput, true);
    document.addEventListener("focus", recordFocus, true);

    const top = (): Route | undefined => browseStack.top();
    // Covered by the player or an overlay, browse owns no presses; Settings is reported as itself.
    const navigationSource: NavigationSource = {
        screen: () => torn || playing ? undefined : settingsScreen !== undefined ? "settings" : diagnosticsScreen(top()?.kind),
        zone: () => settingsScreen === undefined ? host.focusedZone() : undefined,
    };
    const themePrefs = new ThemeMusicPreferences(session);
    // The language the last answer left for this server and profile is shown from the first draw; the server's answer then confirms it.
    const languagePrefs = new AppLanguagePreferences(session, undefined, options.publicStorage === undefined ? undefined : { storage: options.publicStorage, scope: server.server.serverId });
    languagePrefs.applyCached();
    void languagePrefs.refresh();
    let paintedLanguage = textLanguage();
    applyLayoutDirection();
    /**
     * The language the text is read in (the shown language once its file has landed) differs from the one this screen was drawn in: the server's answer differed from the kept one, or Settings
     * changed it. The bar is rebuilt and the screen drawn once more in place, with focus restored by zone and item id as a Back
     * return does. `redraw` is false where the screen is about to be shown anyway. A redraw waits, as it does while browse is covered, while
     * a Select is held or a card or request menu is open, so no press or menu is replaced under the viewer; the next key release runs it.
     */
    const reconcileLanguage = (redraw: boolean): void => {
        if (textLanguage() === paintedLanguage) return;
        if (redraw && (heldSelect() !== undefined || cardActions.active || requestMenu.active)) return;
        paintedLanguage = textLanguage();
        const mirroredBefore = documentIsRightToLeft();
        applyLayoutDirection();
        const focus = host.focused();
        shell.relabel();
        if (redraw) {
            render(focus);
            // A row scrolled before the direction changed keeps a scroll position that points the wrong way now.
            if (documentIsRightToLeft() !== mirroredBefore) host.revealFocused();
        }
        // The retained marquee reads in the old language until its text is written again; previewing the same card would return early.
        // A caller that shows the screen itself afterwards (Settings closing) still needs it, so it runs on this path too.
        shell.repaintShown();
    };
    // A Select is released and a menu is closed by a key, so a waiting language change runs once its handlers have.
    const reconcileAfterKey = (): void => { if (textLanguage() === paintedLanguage) return; window.setTimeout(() => { if (!torn && !playing && settingsScreen === undefined) reconcileLanguage(true); }, 0); };
    document.addEventListener("keyup", reconcileAfterKey);
    const themeCenter = new ThemeMusicCenter(new ThemeMusicController(async (ownerId, themeId) => {
        const probe = document.createElement("audio");
        const grant = await session.call({ ...operations.themePlayback(ownerId, themeId, themeAudioFormats(probe)), profileScoped: true });
        // A root-relative URL is this server's audio route; an absolute one is a proxy's origin.
        const url = artworkUrl(grant.url, context.baseUrl);
        if (url === undefined) throw new Error("Theme audio URL not permitted");
        return { ...grant, url };
    }, grant => options.themeOutput?.(grant) ?? new ElementThemeOutput(grant), createVolumeRamp(clock)), () => session.call({ ...operations.themeCapability(), profileScoped: true }), clock);
    /** The open title page for theme music: a detail or season page, or none. A season that carries no set of its own keeps its series'. */
    const themePage = (): ThemeMusicPage | undefined => {
        const current = top();
        if (torn || settingsScreen !== undefined || (current?.kind !== "item" && current?.kind !== "season")) return undefined;
        const detail = current.data?.detail;
        const series = current.kind === "season" ? browseStack.entries().find(route => route.kind === "item" && route.id === current.seriesId) : undefined;
        return {
            themes: detail?.themes ?? (series?.kind === "item" ? series.data?.detail.themes : undefined),
            isLoading: current.data === undefined,
            isVisible: !document.hidden,
            enabled: themePrefs.playsThemeMusic,
            loop: themePrefs.loops,
        };
    };
    let audiobookActive = false;
    const syncThemeMusic = (): void => themeCenter.update(themePage(), playing || audiobookActive);
    const themeVisibility = (): void => syncThemeMusic();
    document.addEventListener("visibilitychange", themeVisibility);
    themePrefs.subscribe(syncThemeMusic);
    void themePrefs.refresh();
    const requests = createRequests({
        session,
        clock,
        focus: focusReader,
        foreground,
        isPaintBlocked: () => requestMenu.active || playing || cardActions.active || settingsScreen !== undefined,
        onEnsurePresentation: () => presentation.ensure(),
        onCapabilityChange: (capability, { refreshSearch, fromProbe }) => {
            if (torn) return;
            const focus = host.focused();
            shell.setRequestsEnabled(capability.enabled);
            browseStack.publish({ kind: "requests.capability", enabled: capability.enabled, refreshSearch });
            if (!capability.enabled) {
                browseStack.deleteRoot("requests");
                if (top()?.kind === "requests") {
                    // Drop an open card menu without its onClose paint: the stack is about to leave Requests.
                    if (requestMenu.active) requestMenu.destroy();
                    browseStack.closeInadmissible();
                    return;
                }
            }
            if (fromProbe) {
                const target = focus?.zone === "nav" && focus.key === "requests" && !capability.enabled
                    ? { zone: "nav", key: "home" }
                    : focus?.zone === "selector" ? host.focused() : focus;
                if (top()?.kind === "search" || top()?.kind === "requests") render(target);
                else refreshChrome(target);
            }
        },
        onStale: () => {
            browseStack.publish({ kind: "requests.changed" });
        },
        onChange: (page, paint) => {
            const current = top();
            if (torn || playing || cardActions.active || requestMenu.active || settingsScreen !== undefined || current?.kind !== "requests" || current.page !== page) return;
            render(paint?.focus);
            if (paint?.enter) host.focusDefault();
        },
    });
    /** Apple SearchView.audiobooksAvailable on tvOS: the opt-in is on and the profile can see an audiobook library. */
    const audiobooksInSearch = (): boolean => showAudiobooks?.value === true && (pendingHomeLibraries ?? []).some(library => library.type === "audiobooks");
    const makeSearchRoute = (): Extract<Route, { kind: "search" }> => {
        let searchRoute!: Extract<Route, { kind: "search" }>;
        searchRoute = newRoute({
            kind: "search",
            search: createSearch({
                session,
                clock,
                focus: focusReader,
                foreground,
                audiobooksEnabled: audiobooksInSearch,
                requestsEnabled: () => requests.capability.enabled,
                isBlocked: () => playing || cardActions.active || requestMenu.active || settingsScreen !== undefined,
                onSearchCapability: titlePage.seed,
                onRequestsRefused: () => { void requests.probe({ refreshSearch: false }); },
                onChange: paint => {
                    if (!torn && !playing && !cardActions.active && !requestMenu.active && settingsScreen === undefined && top() === searchRoute) {
                        render(paint?.focus);
                    }
                },
            }),
        }) as Extract<Route, { kind: "search" }>;
        return searchRoute;
    };
    let shuffleCapability: ShuffleCapability = { usable: false, scopeKinds: [] };
    let shuffleProbe: Promise<void> | undefined;
    let shuffleStarting = false;
    // A retained route can return after another view has owned the screen.
    let shuffleGeneration = 0;
    let shuffleFailure: { route: Route; text: string } | undefined;
    const requestsController = new AbortController();
    const notifications = new NotificationBadge(session, requestsController.signal, () => {
        if (torn) return;
        shell.setNotifications(notifications.enabled ? notifications.count : undefined);
        if (!notifications.enabled) browseStack.closeInadmissible();
        else if (top()?.kind === "notifications") render();
    });
    const probeShuffles = (): Promise<void> => shuffleProbe ??= session.call({ ...operations.shuffleCapabilities(), profileScoped: true, signal: requestsController.signal }).then(capability => {
        if (torn) return;
        shuffleCapability = capability;
        const current = top();
        if ((current?.kind === "library" && current.discovery?.mode === "Browse" || current?.kind === "libraryResults") && !playing) render(host.focused());
    }, () => undefined);
    // RatingSourcesStore: probed with the first Browse load, dropped with the app's session, and a failed probe leaves the answer empty and asks again.
    let shownRatingSources: ReadonlySet<string> = new Set();
    let ratingSourcesProbe: Promise<void> | undefined;
    const probeRatingSources = (): Promise<void> => ratingSourcesProbe ??= session.call({ ...operations.ratingSources(), profileScoped: true, signal: requestsController.signal }).then(sources => {
        if (torn) return;
        shownRatingSources = sources;
        const current = top();
        if (current?.kind === "library" && current.discovery?.mode === "Browse" && !playing) render(host.focused());
    }, () => { ratingSourcesProbe = undefined; });
    const startShuffle = (current: Extract<Route, { kind: "library" | "libraryResults" }>): void => {
        if (torn || playing || top() !== current || shuffleStarting || !canShuffle(current)) return;
        const discovery = current.kind === "library" ? current.discovery : undefined, generation = shuffleGeneration;
        shuffleStarting = true; shuffleFailure = undefined;
        render({ zone: "controls", key: "shuffle" });
        const owns = (): boolean => !torn && !playing && generation === shuffleGeneration && top() === current && (current.kind === "libraryResults" || current.discovery === discovery && discovery?.mode === "Browse");
        void (async () => {
            try {
                const scope: { id: string; kind: "library" | "library_collection" | "user_collection" } = current.kind === "libraryResults" && current.source.kind === "collection" ? { id: current.source.id, kind: current.source.groupKind === "user_collections" ? "user_collection" : "library_collection" } : { id: current.library.id, kind: "library" };
                const shuffle = await session.call({ ...operations.createShuffle(scope.id, scope.kind), profileScoped: true, replayAfterRefresh: false, signal: requestsController.signal });
                if (!owns()) return;
                await resolutionCap.ready(requestsController.signal);
                if (!owns()) return;
                const request = await shufflePick(spec => read(spec, requestsController.signal), shuffle, resolutionCap.quality);
                if (!owns()) return;
                if (request === undefined) { shuffleFailure = { route: current, text: translate("shuffle.nothingToPlay") }; return; }
                play(request);
            } catch (error) {
                if (owns() && !(error instanceof ApiError && error.aborted)) shuffleFailure = { route: current, text: translate(error instanceof ApiError && error.status === 404 ? "shuffle.notFound" : "shuffle.failed") };
            } finally {
                shuffleStarting = false;
                if (owns()) render(host.focused());
            }
        })();
    };
    // A tab narrows a mixed library to its type, so the route's library can differ from the server's. Tabs can be up before Home's rows.
    const serverLibrary = (id: string): UserLibrary | undefined => (pendingHomeLibraries ?? (home.kind === "home" ? home.data?.libraries : undefined))?.find(library => library.id === id);
    const canShuffle = (route: Extract<Route, { kind: "library" | "libraryResults" }>): boolean => {
        const original = serverLibrary(route.library.id);
        const kind = route.kind === "libraryResults" && route.source.kind === "collection" ? route.source.groupKind === "user_collections" ? "user_collection" : "library_collection" : "library";
        // Shuffle starts video; audiobook shuffle waits for audiobook playback.
        return route.library.type !== "audiobooks" && shuffleCapability.usable && shuffleCapability.scopeKinds.includes(kind) && (original?.type !== "mixed" || route.library.type === "mixed");
    };
    // Apple's showPersonalRoot pops to the tab first, so Watchlist, Favorites and Requests replace each other and one Back pair returns to the tab.
    const clearPersonalRoot = (): void => { browseStack.clearPersonalRoot(); };
    // Apple WatchPartyEntry.isAvailable: the device switch is on and the server can host a synchronized party.
    // One browse-scoped WatchPartyHub mirrors Apple's WatchPartySession.shared so Back from the lobby dismisses the
    // page without leaving the room, and the top bar switches to "Return to Watch Party" while engaged (#783).
    const experimental = new ExperimentalFeatures(options.publicStorage);
    let watchPartyOffered = false;
    let watchPartyHub: WatchPartyHub | undefined;
    let pendingWatchPartyContext: WatchPartyPlaybackContext | undefined;
    let watchPartyPlayerMounted = false;
    const isWatchPartySecondarySheetOpen = (hub: WatchPartyHub): boolean => {
        const current = top();
        if (current?.kind !== "watchParty") return false;
        return hub.state.room !== undefined && hub.state.page.kind !== "lobby";
    };
    const flushPendingWatchPartyContext = (): void => {
        if (torn || watchPartyHub === undefined || pendingWatchPartyContext === undefined || watchPartyPlayerMounted) return;
        if (isWatchPartySecondarySheetOpen(watchPartyHub)) return;
        const next = pendingWatchPartyContext;
        pendingWatchPartyContext = undefined;
        if (samePlaybackContext(watchPartyHub.playbackContext(), next)) {
            options.onWatchPartyContext?.(next, watchPartyHub);
        }
    };
    const syncWatchPartyMenu = (): void => {
        if (!torn) shell.setWatchPartyEngaged(watchPartyHub?.state.room !== undefined);
    };
    const setWatchPartyOffered = (supported: boolean): void => {
        watchPartyOffered = supported && experimental.isEnabled("watchParty");
        if (!torn) shell.setWatchPartyEnabled(watchPartyOffered);
    };
    const ensureWatchPartyHub = (): WatchPartyHub => {
        if (watchPartyHub !== undefined) return watchPartyHub;
        const onWatchPartyContext = options.onWatchPartyContext;
        const hub: WatchPartyHub = new WatchPartyHub(watchPartyApi(session), () => {
            syncWatchPartyMenu();
            if (!torn && top()?.kind === "watchParty") render(hub.takeRefocus() ? undefined : host.focused());
            if (onWatchPartyContext !== undefined) queueMicrotask(flushPendingWatchPartyContext);
        }, {
            supported: watchPartyOffered,
            onSupport: setWatchPartyOffered,
            onLeave: () => {
                host.forgetVisit("watchParty:hub");
                // Rejoining a playing room opens the player from the hub itself, so the route's stored focus is as stale as the visit.
                const current = top();
                if (current?.kind === "watchParty") current.focus = undefined;
            },
            onPlay: request => { handoff(request); },
            ...(onWatchPartyContext === undefined ? {} : {
                onPlaybackContextChange: context => {
                    if (context === undefined) {
                        pendingWatchPartyContext = undefined;
                        watchPartyPlayerMounted = false;
                        onWatchPartyContext(undefined, hub);
                        return;
                    }
                    if (!watchPartyPlayerMounted && isWatchPartySecondarySheetOpen(hub)) {
                        pendingWatchPartyContext = context;
                        return;
                    }
                    pendingWatchPartyContext = undefined;
                    onWatchPartyContext(context, hub);
                },
            }),
        });
        watchPartyHub = hub;
        return hub;
    };
    const probeWatchParty = (): void => {
        if (!experimental.isEnabled("watchParty")) {
            watchPartyHub?.leave();
            watchPartyHub?.stop();
            watchPartyHub = undefined;
            setWatchPartyOffered(false);
            syncWatchPartyMenu();
            return;
        }
        const hub = ensureWatchPartyHub();
        if (hub.state.room === undefined) void hub.check();
    };
    const detailVisits = new WeakMap<Route, string>();
    let detailVisitSequence = 0;
    /** A route leaving the stack for good: drop its route-scoped controllers and focus snapshots. */
    const retireRoute = (route: Route | undefined): void => {
        if (route === undefined) return;
        if (route.kind === "person") route.person.retire();
        if (route.kind === "search") route.search.retire();
        if (route.kind === "requests") route.page.retire();
        if (route.kind === "notifications") { route.inbox.retire(); host.forgetVisit("notifications"); }
        const visit = detailVisits.get(route);
        if (visit !== undefined) host.forgetPresentation(visit);
    };
    // Artwork sizing (Apple ImageSizeCapability): one probe per Browse. The last answer for this
    // server is remembered so Home does not wait for it; a failed probe leaves per-slot widths off.
    const imageKey = `silo.imageCapability:${server.server.serverId}`;
    // Apple remembers section_item_limit_max per server (SectionItemLimitSupport.swift:54-90)
    // and sends min(max, 20) on the first Home read. Unknown stays unsent until the probe answers.
    const homeLimitKey = `silo.homeSectionItemLimit:${server.server.serverId}`;
    let homeLimitKnown = false;
    let homeLimitMax: number | null = null;
    try {
        const raw = options.publicStorage?.getItem(homeLimitKey);
        if (raw === "none") { homeLimitKnown = true; homeLimitMax = null; }
        else if (raw !== null && raw !== undefined && /^[1-9]\d*$/.test(raw)) { homeLimitKnown = true; homeLimitMax = Number(raw); }
    } catch { /* An unreadable optional cache leaves the probe in charge. */ }
    const homeItemLimit = (): number | undefined => homeLimitMax === null ? undefined : Math.min(homeLimitMax, HOME_SECTION_CARDS);
    const rememberHomeLimit = (max: number | null): void => {
        homeLimitKnown = true;
        homeLimitMax = max === null || max < 1 ? null : max;
        try { options.publicStorage?.setItem(homeLimitKey, homeLimitMax === null ? "none" : String(homeLimitMax)); }
        catch { /* The in-memory answer still decides this Browse. */ }
    };
    let imageCapability: ImageCapabilities | undefined;
    try { imageCapability = rememberedImages(options.publicStorage?.getItem(imageKey)); }
    catch { /* Missing optional cache data leaves the capability probe in charge. */ }
    let imageProbe: Promise<ImageCapabilities | undefined> | undefined;
    let homeArtworkAttempt: Readonly<Record<string, string>> | undefined;
    const libraryArtworkAttempts = new WeakMap<Route, Readonly<Record<string, string>>>();
    /** TVLibraryTypeTabView.mediaScope (:77-87): only a mixed library opened from the Movies or Series tab is narrowed. */
    function videoScope(library: UserLibrary): VideoScope | undefined {
        if (serverLibrary(library.id)?.type !== "mixed") return undefined;
        return library.type === "movies" ? "movie" : library.type === "series" ? "series" : undefined;
    }
    function upgradeLibraryArtwork(): void {
        const current = top();
        if (current?.kind !== "library" || current.discovery?.mode !== "Recommended" || current.discovery.data === undefined || torn || playing || cardActions.active || foreground.busy() || current.failure !== undefined) return;
        const attempt = libraryArtworkAttempts.get(current);
        const query = homeArtworkQuery(imageCapability, window.devicePixelRatio);
        if (attempt === undefined || !Object.entries(query).some(([key, value]) => attempt[key] !== value)) return;
        // A mixed tab's refilled cards were not in the inline rows, so the upgrade reads them through the same refill.
        load(current, signal => readSections(current.library, spec => read(spec, signal), query, videoScope(current.library)).then(result => result.sections).catch((error: unknown) => {
            if (error instanceof ApiError && !error.aborted) return undefined;
            throw error;
        }), sections => {
            libraryArtworkAttempts.set(current, query);
            const state = current.discovery;
            if (sections !== undefined && state?.mode === "Recommended" && state.data !== undefined) {
                const artwork = new Map(sections.map(section => [section.id, new Map(section.items.map(card => [card.id, card]))]));
                state.data = { ...state.data, sections: state.data.sections.map(section => ({ ...section, items: section.items.map(card => {
                    const sized = artwork.get(section.id)?.get(card.id);
                    return sized === undefined ? card : { ...card,
                        posterUrl: sized.posterUrl ?? card.posterUrl,
                        backdropUrl: sized.backdropUrl ?? card.backdropUrl,
                        backdropThumbhash: sized.backdropThumbhash ?? card.backdropThumbhash,
                        seriesBackdropUrl: sized.seriesBackdropUrl ?? card.seriesBackdropUrl,
                        logoUrl: sized.logoUrl ?? card.logoUrl,
                    };
                }) })) };
            }
            return host.focused();
        }, true);
    }
    function upgradeHomeArtwork(): void {
        if (home.kind !== "home") return;
        const data = home.data;
        if (torn || playing || cardActions.active || top() !== home || foreground.busy() || data === undefined || home.failure !== undefined || homeArtworkAttempt === undefined) return;
        const query = homeArtworkQuery(imageCapability, window.devicePixelRatio);
        // Named sizes such as "medium" and "large" are not numbers, so any changed query value refetches.
        // The row cap still goes with that read (listHomeSections item_limit).
        if (!Object.entries(query).some(([key, value]) => homeArtworkAttempt?.[key] !== value)) return;
        load(home, signal => read(operations.listHomeSections(query, homeItemLimit()), signal).catch((error: unknown) => {
            if (error instanceof ApiError && !error.aborted) return undefined;
            throw error;
        }), sections => {
            homeArtworkAttempt = query;
            const currentData = home.data;
            if (sections !== undefined && currentData !== undefined) {
                const artwork = new Map(sections.map(section => [section.id, new Map(section.items.map(card => [card.id, card]))]));
                home.data = { ...currentData, sections: currentData.sections.map(section => ({ ...section, items: section.items.map(card => {
                    const sized = artwork.get(section.id)?.get(card.id);
                    return sized === undefined ? card : { ...card,
                        posterUrl: sized.posterUrl ?? card.posterUrl,
                        backdropUrl: sized.backdropUrl ?? card.backdropUrl,
                        backdropThumbhash: sized.backdropThumbhash ?? card.backdropThumbhash,
                        seriesBackdropUrl: sized.seriesBackdropUrl ?? card.seriesBackdropUrl,
                        logoUrl: sized.logoUrl ?? card.logoUrl,
                    };
                }) })) };
            }
            return host.focused();
        }, true);
    }
    const episodeArtwork = (): Record<string, string> => episodeArtworkQuery(imageCapability, window.devicePixelRatio);
    // Apple's episode read waits for the probe when no capability is known yet (`requestQueryForImageRequest`), bounded only by its HTTP timeout.
    // A stalled probe would hold the first rail read for two 15 s attempts, so the wait is capped and the read falls back to `small`. A settled probe never waits again. Details itself does not wait.
    const episodeArtworkWhenKnown = async (): Promise<Record<string, string>> => {
        if (imageCapability === undefined) {
            let timer: ReturnType<typeof setTimeout> | undefined;
            const cap = new Promise<void>(resolve => { timer = setTimeout(resolve, EPISODE_PROBE_WAIT_MILLISECONDS); });
            await Promise.race([probeImages(), cap]);
            clearTimeout(timer);
        }
        return episodeArtwork();
    };
    const probeImages = (): Promise<ImageCapabilities | undefined> => imageProbe ??= session.call({ ...operations.imageCapabilities(), profileScoped: true, signal: requestsController.signal }).then(found => {
        if (torn) return undefined;
        imageCapability = found;
        try { options.publicStorage?.setItem(imageKey, JSON.stringify({ state: found.state, param: found.param, sizes: found.sizes, slot_width_params: found.slotWidthParams })); }
        catch { /* Cache persistence cannot turn a successful capability probe into a failure. */ }
        upgradeHomeArtwork();
        upgradeLibraryArtwork();
        return found;
    }, () => undefined);
    void probeImages();
    const requestsVisibility = (): void => {
        homeRealtime?.setVisible(isDocumentVisible());
        if (document.hidden) {
            // A libraries miss is read again on the next foreground, as Apple does
            // after backgrounding (TVMainTabView scenePhase, TVMainTabView.swift:334-342).
            homeLibrariesNeedForeground = true;
            return;
        }
        void requests.probe();
        void notifications.probe();
        const current = top();
        if (current !== undefined) recoverCachedRoute(current);
        if (!homeLibrariesFailed || !homeLibrariesNeedForeground) return;
        homeLibrariesNeedForeground = false;
        retryHomeLibraries?.();
    };
    document.addEventListener("visibilitychange", requestsVisibility);

    const teardown = (): void => {
        cancelOfflineRefresh();
        if (session.call === wrappedCall) session.call = originalCall;
        if (torn) {
            return;
        }
        torn = true;
        options.diagnostics?.navigation.detach(navigationSource);
        translations.reset();
        presentation.stop();
        resolutionCap.stop();
        startupSettings.destroy();
        playerSettings.destroy();
        episodeSpoilers?.stop();
        document.removeEventListener("visibilitychange", themeVisibility);
        window.visualViewport?.removeEventListener("resize", keyboardUp);
        window.removeEventListener("resize", keyboardUp);
        themePrefs.stop();
        languagePrefs.stop();
        themeCenter.reset();
        activeSection?.stop();
        if (activeBrowse !== undefined) stopFeed(activeBrowse);
        if (activePersonal !== undefined) stopFeed(activePersonal);
        homeDetails.stop();
        homeRealtime?.stop();
        navigation.destroy();
        requestsController.abort();
        requests.dispose();
        watchPartyHub?.stop();
        watchPartyHub = undefined;
        pendingWatchPartyContext = undefined;
        watchPartyPlayerMounted = false;
        document.removeEventListener("visibilitychange", requestsVisibility);
        cardActions.destroy();
        requestMenu.destroy();
        menuOrigin = undefined;
        browseStack.dispose();
        stopDetails();
        settingsScreen?.destroy();
        settingsScreen = undefined;
        // Sign-in and profile screens still read English, so they stay left to right.
        clearLayoutDirection();
        homeLibraries?.abort();
        cancelCalendarDay();
        document.removeEventListener("keydown", recordKey, true);
        document.removeEventListener("keyup", reconcileAfterKey);
        document.removeEventListener("pointerdown", recordInput, true);
        document.removeEventListener("focus", recordFocus, true);
        seriesSeasons.clear();
        repickSeasons.clear();
        visitOrder.clear();
        shell.destroy();
        host.destroy();
        if (container.parentNode === root) {
            root.removeChild(container);
        }
    };

    /** Browse routes whose read in flight is a next page, not a full re-read. */
    const browseAppends = new WeakSet<Route>();
    /** Runs one read for the top route; an answer for a route or query no longer shown is dropped. */
    const load = <T>(current: Route, read: (signal: AbortSignal) => Promise<T>, apply: (value: T) => FocusTarget | void, quiet = false, onSettled?: () => void): void => {
        readStamps.set(current, notInterestedStore.stamp());
        const entryRevision = inputRevision;
        const enterResults = !quiet && (current.kind === "personal" || (current.kind === "library" && host.focused()?.key !== "sort"));
        current.slow = false;
        const slot = foreground.begin({
            quiet,
            onSlow: () => {
                if (top() === current) {
                    current.slow = true;
                    render();
                }
            },
        });
        read(slot.signal).then(
            (value) => {
                if (!slot.active() || torn) {
                    return;
                }
                slot.finish();
                current.failure = undefined;
                current.stale = false;
                const focus = apply(value);
                if (top() === current) {
                    const enterContent = enterResults && inputRevision === entryRevision;
                    const lateCalendarContext = (current.kind === "item" && current.seriesContext !== undefined) || (current.kind === "season" && current.episodeId !== undefined);
                    const nextFocus = lateCalendarContext && inputRevision !== entryRevision ? host.focused() : (current.kind === "library" || (current.kind === "personal" && !quiet)) && !enterContent ? host.focused() : focus;
                    render(nextFocus === undefined ? undefined : nextFocus);
                    if (enterContent) host.focusDefault();
                }
            },
            (error: unknown) => {
                if (!slot.active() || torn || slot.signal.aborted) {
                    return;
                }
                slot.finish();
                if (error instanceof ApiError && error.problemId === "invalid_cursor" && (current.kind === "homeSection" || current.kind === "personal" || current.kind === "library" || current.kind === "libraryResults") && current.pages !== undefined) {
                    Object.assign(current.pages, newPages());
                    current.focus = undefined;
                    if (current.kind === "personal" || current.kind === "homeSection") current.pendingIndex = undefined;
                    if (current.kind === "personal") personalSnapshots.delete(current);
                }
                const text = error instanceof CalendarTimezoneError ? error.message : failureText(error, current);
                if ((current.kind === "item" || current.kind === "audiobook" || current.kind === "home") && error instanceof ApiError && (error.status === 403 || error.status === 404)) {
                    if (current.kind === "item" || current.kind === "audiobook") discardVisitedDetails(current.id);
                    current.data = undefined;
                    if (current.kind === "home") shell.update([]);
                }
                if (text === undefined) {
                    // A defect, not a server answer: offer a retry, and surface it as uncaught.
                    clock.schedule(() => {
                        throw error;
                    }, 0);
                }
                // Apple WatchlistView, FavoritesView and HistoryViewModel: a failed later page keeps the rows and does not become the error screen.
                if (current.kind === "personal" && (current.pages.page?.items.length ?? 0) > 0 && text !== undefined) {
                    current.failure = current.source === "favorites" && !personalEndCanReenter(container) ? text : undefined;
                    current.error = undefined;
                    if (top() === current) render(host.focused());
                    return;
                }
                // TVLibraryGridViewModel.swift:337-339: a failed later Browse page keeps the grid and shows nothing; the next approach to the end reads again.
                if (current.kind === "library" && current.discovery?.mode === "Browse" && (current.pages.page?.items.length ?? 0) > 0 && text !== undefined) {
                    if (browseAppends.has(current)) {
                        waitForFeedEnd(current.pages);
                        current.failure = undefined;
                        current.error = undefined;
                        if (top() === current) render(host.focused());
                        return;
                    }
                    // A full re-read (after a card change, say) starts from an empty grid, as Apple's reload does (:249-261), so its
                    // failure is the error page with Try Again rather than cards that are known to be stale.
                    current.pages.page = undefined;
                    current.discovery.snapshot = undefined;
                }
                current.failure = text ?? "Something went wrong. Try again.";
                // A generic error keeps Apple's keyed message so a late language redraws it; a route's own wording (no key) replaces it.
                const state = errorState(error);
                const body = error instanceof CalendarTimezoneError ? undefined : failureBody(error, current);
                current.error = body === undefined ? state : { ...state, route: body };
                // Apple BoxSetDetailViewModel.errorState: a 404 keeps Not found but says why a box set can be missing.
                if (current.kind === "boxSet" && current.error.kind === "notFound" && text !== undefined) current.error = { ...current.error, body: { key: "boxSets.unavailableMessage" } };
                if (current.kind === "calendar") current.calendar.error = error instanceof CalendarTimezoneError ? failureState(error.message) : errorState(error);
                if (top() === current) {
                    render();
                }
            },
        ).finally(() => {
            onSettled?.();
        });
    };

    const read = <T>(spec: RequestSpec<T>, signal: AbortSignal): Promise<T> => cache.read({ ...spec, signal }, request => session.call({ ...request, profileScoped: true }));
    const routeOffline = (current: Route): boolean => {
        if ((current.kind === "item" || current.kind === "season" || current.kind === "audiobook") && current.data?.details?.offline === true) return true;
        const specs = current.kind === "home" ? [operations.listHomeSections(), operations.listUserLibraries(), operations.hiddenLibraries()]
            : current.kind === "for_you" ? [operations.recommendations()]
            : current.kind === "item" ? [operations.getCatalogItem(current.id), operations.listSeriesSeasons(current.id)]
            : current.kind === "audiobook" ? [operations.getAudiobook(current.id)]
            : current.kind === "season" ? [operations.listSeasonEpisodes(current.seriesId, current.seasonNumber, episodeArtwork()), ...(current.id === undefined ? [] : [operations.getCatalogItem(current.id)])] : [];
        return specs.some(spec => cache.isOffline(spec));
    };
    const recoverCachedRoute = (current: Route): void => {
        offlineRefreshAt = undefined;
        cancelOfflineRefresh();
        if (torn || top() !== current || (!routeOffline(current) && !deferredDetails.has(current))) return;
        const details = current.kind === "item" || current.kind === "season" || current.kind === "audiobook" ? current.data?.details : undefined;
        if (playing || foreground.busy() || document.hidden || cardActions.active || settingsScreen !== undefined || details?.panel !== undefined || details?.busy || details?.preparingPlay || details?.alert !== undefined) {
            cancelOfflineRefresh = clock.schedule(() => recoverCachedRoute(current), 15000);
            return;
        }
        loadRoute(current, true);
    };
    // Join the capabilities probe when this server's row cap is unknown, so the first
    // sections read can ask for short rows (SiloAPI.withSectionItemLimit, SiloAPI.swift:155).
    // A known answer is used at once; a later probe only updates the next visit.
    let homeLimitFlight: Promise<void> | undefined;
    const probeHomeLimit = (signal: AbortSignal): Promise<void> => {
        if (homeLimitKnown) return Promise.resolve();
        const flight = homeLimitFlight ?? session.call({ ...operations.homeCapabilities(), profileScoped: true, signal }).then(found => {
            const max = found.state === "available" && found.sectionItemLimitMax !== undefined && found.sectionItemLimitMax > 0 ? found.sectionItemLimitMax : null;
            rememberHomeLimit(max);
        }, (error: unknown) => {
            if (error instanceof ApiError && error.aborted) throw error;
            // A missing capabilities read means the server offers no row cap (SiloAPI.swift:179-180).
            if (error instanceof ApiError && error.status === 404) rememberHomeLimit(null);
        }).finally(() => { if (homeLimitFlight === flight) homeLimitFlight = undefined; });
        homeLimitFlight = flight;
        // The shared read keeps the first visit's signal. A return that joined it
        // after that visit left starts its own read instead of keeping the abort.
        return flight.catch((error: unknown) => {
            if (error instanceof ApiError && error.aborted && !signal.aborted) return probeHomeLimit(signal);
            throw error;
        });
    };
    const readHomeSections = async (signal: AbortSignal, artworkQuery: ReturnType<typeof homeArtworkQuery>): Promise<HomeSection[]> => {
        await probeHomeLimit(signal);
        const limit = homeItemLimit();
        try {
            return await read(operations.listHomeSections(artworkQuery, limit), signal);
        } catch (error) {
            if (limit === undefined || !unsupportedHomeItemLimit(error)) throw error;
            rememberHomeLimit(null);
            return await read(operations.listHomeSections(artworkQuery), signal);
        }
    };
    // Library tabs are not part of the Home rows. Apple paints sections without waiting
    // for them (HomeViewModel.fetchAndApplySections, HomeViewModel.swift:237).
    const libraryTabsKey = JSON.stringify([server.server.serverId, session.account?.id, session.activeProfile.id]);
    const rememberLibraryTabs = (visible: readonly UserLibrary[]): void => {
        rememberedLibraryTabs.set(libraryTabsKey, visible.map(library => ({ ...library })));
    };
    let pendingHomeLibraries: UserLibrary[] | undefined = rememberedLibraryTabs.get(libraryTabsKey)?.map(library => ({ ...library }));
    let knownHiddenLibraries: readonly string[] | undefined = cache.peek(operations.hiddenLibraries());
    const readVisibleLibraries = (signal: AbortSignal): Promise<{ all: UserLibrary[]; visible: UserLibrary[] }> =>
        Promise.all([
            read(operations.listUserLibraries(), signal),
            read(operations.hiddenLibraries(), signal).then(
                hidden => {
                    knownHiddenLibraries = hidden;
                    return hidden;
                },
                (error: unknown) => {
                    if (error instanceof ApiError && !error.aborted) {
                        return knownHiddenLibraries ?? cache.peek(operations.hiddenLibraries()) ?? [];
                    }
                    throw error;
                },
            ),
        ]).then(([all, hidden]) => ({ all, visible: visibleLibraries(all, hidden) }));
    const readHomeLibraries = (current: Extract<Route, { kind: "home" }>): void => {
        homeLibraries?.abort();
        const controller = new AbortController();
        homeLibraries = controller;
        const signal = controller.signal;
        void readVisibleLibraries(signal).then(({ all, visible }) => {
            if (signal.aborted || torn || current.kind !== "home") return;
            homeLibrariesFailed = false;
            knownLibrariesLoaded = true;
            knownAudiobookLibraryIds = new Set(all.filter(library => library.type === "audiobooks").map(library => library.id));
            const hadAudiobooks = audiobooksInSearch();
            rememberLibraryTabs(visible);
            pendingHomeLibraries = visible;
            const audiobooksChanged = audiobooksInSearch() !== hadAudiobooks;
            // shell.update replaces the nav, including a focused tab. Keep the target captured
            // before that replacement so Back from Settings stays on Profiles.
            // Library tabs fill the bar while Home is still the empty loading page (TVMainTabView
            // seeds them before sections; waiting for rows left the bar short).
            const focus = host.focused();
            const shown = top();
            let homeSectionsChanged = false;
            if (current.data !== undefined) {
                const prevSections = current.data.sections;
                const sourceSections = pendingHomeSections.get(current) ?? prevSections;
                const nextSections = filterHomeSections(current, sourceSections);
                homeSectionsChanged = sectionsChanged(prevSections, nextSections);
                current.data = { ...current.data, libraries: visible, sections: nextSections };
                if (homeSectionsChanged && shown === current) presentEnrichment(nextSections, false);
            }
            shell.update(visible);
            if (audiobooksChanged && shown?.kind === "personal" && shown.source === "favorites") {
                const resolved = resolvePersonalFilter(shown.filter, audiobooksInSearch());
                if (resolved !== shown.filter) {
                    personalSnapshots.delete(shown);
                    shown.pages = newPages();
                    shown.pendingIndex = undefined;
                    shown.elsewhere = false;
                    shown.filter = resolved;
                    loadPersonal(shown, true, false);
                } else if (shown.pages.page === undefined || shown.pages.page.items.length === 0) {
                    shown.elsewhere = false;
                    loadPersonal(shown, true, false);
                }
            }
            const shownShell = shown?.kind === "home" || shown?.kind === "for_you" || shown?.kind === "library" || shown?.kind === "personal" || shown?.kind === "calendar";
            // Library views (for serverLibrary/canShuffle) and Favorites after an audiobooks change rebuild body content;
            // other shell routes only need chrome/zone sync so Home DOM stays intact when a dropdown is open.
            const needsFullRender = shown?.kind === "library" || (homeSectionsChanged && shown === current) || (audiobooksChanged && shown?.kind === "personal" && shown.source === "favorites");
            if (!playing && shownShell && settingsScreen === undefined && !cardActions.active) {
                if (needsFullRender) render(focus);
                else refreshChrome(focus);
            }
        }, (error: unknown) => {
            if (signal.aborted || torn || (error instanceof ApiError && error.aborted)) return;
            if (error instanceof ApiError) {
                // Home rows stay, and so does this profile's bar (seeded above, or empty
                // when this profile has never loaded). Apple keeps that bar and shows no
                // error (TVMainTabView.swift:1032-1036). The previous profile's libraries
                // were already dropped when the authority changed (TVMainTabView.swift:1008-1014).
                homeLibrariesFailed = true;
                return;
            }
            clock.schedule(() => { throw error; }, 0);
        });
    };
    const isHomeOverlayOpen = (): boolean =>
        cardActions.active
        || requestMenu.active
        || settingsScreen !== undefined
        || shell.confirmationOpen
        || (options.isExternalOverlayOpen?.() ?? false);
    const readQuietly = <T>(
        promise: Promise<T>,
        signal: AbortSignal,
    ): Promise<{ readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: ApiError | SessionError }> =>
        promise.then(
            value => ({ ok: true as const, value }),
            (error: unknown) => {
                if (signal.aborted || (error instanceof ApiError && error.aborted)) throw error;
                if (error instanceof ApiError || error instanceof SessionError) return { ok: false as const, error };
                throw error;
            },
        );
    const fetchHomeRefreshData = async (
        request: HomeRealtimeRefreshRequest,
        artworkQuery: ReturnType<typeof homeArtworkQuery>,
    ): Promise<{
        readonly sections: HomeSection[] | undefined;
        readonly sectionsError: ApiError | SessionError | undefined;
        readonly libraries: { readonly all: UserLibrary[]; readonly visible: UserLibrary[] } | undefined;
        readonly librariesFailed: boolean;
    }> => {
        if (!request.refreshLibraries) {
            const sectionsResult = await readQuietly(readHomeSections(request.signal, artworkQuery), request.signal);
            return {
                sections: sectionsResult.ok ? sectionsResult.value : undefined,
                sectionsError: sectionsResult.ok ? undefined : sectionsResult.error,
                libraries: undefined,
                librariesFailed: false,
            };
        }
        const [sectionsResult, librariesResult] = await Promise.all([
            readQuietly(readHomeSections(request.signal, artworkQuery), request.signal),
            readQuietly(readVisibleLibraries(request.signal), request.signal),
        ]);
        return {
            sections: sectionsResult.ok ? sectionsResult.value : undefined,
            sectionsError: sectionsResult.ok ? undefined : sectionsResult.error,
            libraries: librariesResult.ok ? librariesResult.value : undefined,
            librariesFailed: !librariesResult.ok,
        };
    };
    const refreshHomeQuietly = async (request: HomeRealtimeRefreshRequest): Promise<void> => {
        if (torn || playing || top() !== home || request.signal.aborted) return;
        if (homeLoadInFlight) {
            homeRealtime?.defer({
                reason: request.reason,
                refreshLibraries: request.refreshLibraries,
                ...(request.invalidatedIds === undefined ? {} : { invalidatedIds: request.invalidatedIds }),
            });
            return;
        }
        if (home.kind === "home" && home.data === undefined) {
            loadRoute(home, false);
            return;
        }
        const generation = session.authorityGeneration;
        const profileId = session.activeProfile?.id;
        if (profileId === undefined) return;
        const loadToken = homeLoadToken;
        const accessToken = homeAccessToken;
        const artworkQuery = homeArtworkQuery(imageCapability, window.devicePixelRatio);
        if (request.refreshLibraries) {
            homeLibraries?.abort();
            homeLibraries = undefined;
        }
        if (request.reason === "access_changed") {
            cache.invalidate();
        }
        let result: {
            readonly sections: HomeSection[] | undefined;
            readonly sectionsError: ApiError | SessionError | undefined;
            readonly libraries: { readonly all: UserLibrary[]; readonly visible: UserLibrary[] } | undefined;
            readonly librariesFailed: boolean;
        };
        try {
            result = await fetchHomeRefreshData(request, artworkQuery);
        } catch (error) {
            if (request.signal.aborted || torn || (error instanceof ApiError && error.aborted)) return;
            if (error instanceof ApiError || error instanceof SessionError) return;
            clock.schedule(() => { throw error; }, 0);
            return;
        }
        if (torn || playing || top() !== home || request.signal.aborted
            || homeLoadInFlight || homeLoadToken !== loadToken || homeAccessToken !== accessToken
            || session.authorityGeneration !== generation || session.activeProfile?.id !== profileId) {
            return;
        }
        if (isHomeOverlayOpen()) {
            const sectionsRefused = result.sectionsError instanceof ApiError
                && (result.sectionsError.status === 403 || result.sectionsError.status === 404);
            if (sectionsRefused && result.sectionsError instanceof ApiError) {
                pendingHomeRefusal = { error: result.sectionsError, libraries: result.libraries };
                return;
            }
            homeRealtime?.defer({
                reason: request.reason,
                refreshLibraries: request.refreshLibraries,
                ...(request.invalidatedIds === undefined ? {} : { invalidatedIds: request.invalidatedIds }),
            });
            return;
        }
        if (result.librariesFailed) homeLibrariesFailed = true;
        const onlineSections = result.sections !== undefined && !cache.isOffline(operations.listHomeSections());
        const onlineLibraries = result.libraries !== undefined && !cache.isOffline(operations.listUserLibraries());
        const onlineRefresh = onlineSections || onlineLibraries;
        if (onlineRefresh && request.refreshLibraries && request.reason !== "access_changed" && request.reason !== "catalog") {
            const staleSpecs: RequestSpec<unknown>[] = [operations.recommendations()];
            for (const id of request.invalidatedIds ?? []) {
                staleSpecs.push(operations.getCatalogItem(id), operations.listSeriesSeasons(id), operations.getAudiobook(id));
            }
            cache.discardMany(staleSpecs);
        }
        if (request.reason === "access_changed" || (onlineRefresh && request.refreshLibraries && request.reason !== "catalog")) {
            browseStack.publish({ kind: "catalog.changed" });
        }
        const sectionsRefused = result.sectionsError instanceof ApiError
            && (result.sectionsError.status === 403 || result.sectionsError.status === 404);
        if (result.sections === undefined && result.libraries === undefined && !sectionsRefused) return;
        const focus = host.focused();
        if (sectionsRefused && result.sectionsError instanceof ApiError) {
            applyHomeRefusal(result.sectionsError, result.libraries);
            return;
        }
        if (result.libraries !== undefined) {
            homeLibrariesFailed = false;
            knownLibrariesLoaded = true;
            knownAudiobookLibraryIds = new Set(result.libraries.all.filter(library => library.type === "audiobooks").map(library => library.id));
            rememberLibraryTabs(result.libraries.visible);
            pendingHomeLibraries = result.libraries.visible;
            shell.update(result.libraries.visible);
        }
        if (result.sections !== undefined) {
            pendingHomeRefusal = undefined;
            const activeLibraries = result.libraries?.visible ?? pendingHomeLibraries ?? (home.kind === "home" ? home.data?.libraries : undefined) ?? [];
            const visibleSections = filterHomeSections(home, result.sections);
            if (home.kind === "home") {
                home.data = { libraries: activeLibraries, sections: visibleSections };
                home.stale = false;
                home.failure = undefined;
                home.error = undefined;
            }
            homeArtworkAttempt = artworkQuery;
            presentEnrichment(visibleSections, false);
            queueMicrotask(upgradeHomeArtwork);
            render(focus);
            return;
        }
        if (result.libraries !== undefined) {
            let homeSectionsChanged = false;
            if (home.kind === "home" && home.data !== undefined) {
                const prevSections = home.data.sections;
                const sourceSections = pendingHomeSections.get(home) ?? prevSections;
                const nextSections = filterHomeSections(home, sourceSections);
                homeSectionsChanged = sectionsChanged(prevSections, nextSections);
                home.data = { ...home.data, libraries: result.libraries.visible, sections: nextSections };
                if (homeSectionsChanged) presentEnrichment(nextSections, false);
            }
            if (homeSectionsChanged) render(focus);
            else refreshChrome(focus);
        }
    };
    function applyHomeRefusal(
        error: ApiError,
        libraries: { readonly all: UserLibrary[]; readonly visible: UserLibrary[] } | undefined,
    ): void {
        pendingHomeRefusal = undefined;
        if (top() === home) {
            homeLoadToken++;
            homeLoadInFlight = false;
            foreground.abort();
        }
        if (libraries !== undefined) {
            homeLibrariesFailed = false;
            knownLibrariesLoaded = true;
            knownAudiobookLibraryIds = new Set(libraries.all.filter(library => library.type === "audiobooks").map(library => library.id));
            rememberLibraryTabs(libraries.visible);
            pendingHomeLibraries = libraries.visible;
            shell.update(libraries.visible);
        } else {
            shell.update([]);
        }
        if (home.kind === "home") {
            home.data = undefined;
            home.failure = failureText(error, home) ?? "Something went wrong. Try again.";
            const state = errorState(error);
            const body = failureBody(error, home);
            home.error = body === undefined ? state : { ...state, route: body };
        }
        render();
    }
    function notifyHomeOverlayClosed(): void {
        if (torn) return;
        if (pendingHomeRefusal !== undefined && !isHomeOverlayOpen() && !playing && top() === home) {
            const refusal = pendingHomeRefusal;
            applyHomeRefusal(refusal.error, refusal.libraries);
        }
        homeRealtime?.notifyOverlayClosed();
    }
    homeRealtime = new HomeRealtimeCoordinator({
        session,
        clock,
        refresh: refreshHomeQuietly,
        onCatalogChanged: (ids) => {
            if (torn) return;
            const staleSpecs: RequestSpec<unknown>[] = [
                operations.listHomeSections(),
                operations.recommendations(),
                operations.listUserLibraries(),
                operations.hiddenLibraries(),
            ];
            for (const id of ids) {
                staleSpecs.push(operations.getCatalogItem(id), operations.listSeriesSeasons(id), operations.getAudiobook(id));
            }
            cache.discardMany(staleSpecs);
            browseStack.publish({ kind: "catalog.changed" });
        },
        onAccessChanged: () => {
            if (torn) return;
            homeAccessToken++;
            if (homeLoadInFlight || top() === home) {
                homeLoadToken++;
                homeLoadInFlight = false;
                foreground.abort();
            }
            homeLibraries?.abort();
            homeLibraries = undefined;
            cache.invalidate();
            rememberedLibraryTabs.delete(libraryTabsKey);
            pendingHomeLibraries = undefined;
            browseStack.publish({ kind: "catalog.changed" });
        },
        isDeferred: () => homeLoadInFlight || isHomeOverlayOpen(),
        ...(options.eventsSocket === undefined ? {} : { socket: options.eventsSocket }),
    });
    homeRealtime.setVisible(isDocumentVisible());
    const syncHomeRealtime = (): void => {
        homeRealtime?.setHomeActive(!torn && !playing && top() === home);
    };
    // Detail the rows don't carry. Continue Watching reads its saved file when the row loads, four at a time.
    // Every other title waits until the marquee has rested (TVFocusMarquee.loadEnrichment).
    const homeDetails = new HomeEnrichment((spec, signal) => session.call({ ...spec, signal, profileScoped: true }), id => { if (!torn) shell.refreshDetails(id); }, () => {
        // Continue Watching cards redraw once with saved-file badges, keeping focus where it is.
        const current = top();
        if (!torn && !playing && current !== undefined && (current.kind === "home" || isSectionRoute(current) || current.kind === "libraryResults" || (current.kind === "library" && current.discovery?.mode === "Recommended")) && presentation.cardOverlays !== undefined) {
            activeSection?.invalidate();
            render(host.focused());
        }
    }, (fn, ms) => clock.schedule(fn, ms));
    // CollectionOwnerName: another profile's shared collection names its owner from this login's profile list, read once when a row needs it
    // (not on focus), and the shown hero is drawn again when it lands. A failed read leaves the cards without a by line (Apple's `try?` reads nil) until this screen is opened again.
    let ownerNames: ReadonlyMap<string, string> | undefined;
    let ownerNamesRequested = false;
    const readOwnerNames = (sections: readonly { readonly collections?: readonly SectionCollectionCard[] | undefined }[]): void => {
        if (ownerNames !== undefined || ownerNamesRequested) return;
        const acting = session.activeProfile?.id;
        if (!sections.some(section => section.collections?.some(card => card.creatorProfileId !== undefined && card.creatorProfileId !== acting) === true)) return;
        ownerNamesRequested = true;
        void server.profiles.list().then(list => {
            if (torn) return;
            ownerNames = new Map(list.map(profile => [profile.id, profile.name]));
            render(host.focused());
            // A hero left showing a collection (focus has moved to the top bar) is built again with the name; no card focus is needed, and nothing is read.
            const shown = shell.shownPreview();
            if (shown?.card.collection !== undefined && !playing) context.preview?.(collectionRowPreview(shown.card.collection, context.ownerName?.(shown.card.collection.creatorProfileId)), shown.row, false, false, false);
        }, () => undefined);
    };
    const presentEnrichment = (sections: Parameters<typeof homeRows>[0], prewarmRatings: boolean): void => {
        readOwnerNames(sections);
        homeDetails.present(homeRows(sections).map(row => ({ cards: row.cards, continuing: row.continuing })), prewarmRatings);
    };

    const detailsChanged = (current: Route, returnKey?: string): void => {
        if (current.kind === "item" || current.kind === "season" || current.kind === "audiobook") {
            const details = current.data?.details;
            for (const owner of details?.seasonStates.values() ?? []) if (owner.pending) invalidateWatched(current, owner.detail);
            if (details?.detail.type === "episode" && (details.audioPreference.pending || details.subtitlePreference.pending)) {
                for (const entry of browseStack.entries()) {
                    if (entry.kind === "item" || entry.kind === "season") entry.data?.details?.noteEpisodePreference(details.detail.id, true, details.detail.seriesId);
                }
            }
            const changes = current.data?.details?.changes;
            if (changes !== undefined && [...changes.values()].some(change => change.pending)) {
                browseStack.publish({ kind: "title.personal" });
            }
        }
        if ((current.kind === "item" || current.kind === "season" || current.kind === "audiobook") && current.data?.details?.changes.get("watched")?.pending) {
            invalidateWatched(current, current.data.details.detail);
        }
        if (top() !== current) return;
        if (returnKey !== undefined || interactions !== renderedInteractions) { paintDetails(current, returnKey); return; }
        if (detailsPaint !== undefined) cancelAnimationFrame(detailsPaint.frame);
        detailsPaint = { current, frame: requestAnimationFrame(flushDetailsPaint) };
    };

    const paintDetails = (current: Route, returnKey?: string): void => {
        if (top() !== current) return;
        // The card menu redraws its own rows; the screen under it rerenders when it closes.
        if (cardActions.active) cardActions.refresh();
        else {
            const focus = host.focused();
            const series = (current.kind === "item" || current.kind === "season") ? current.data?.details?.series : undefined;
            const retry = focus?.key === "retry-episodes" && series?.failed;
            render(returnKey === undefined ? retry ? focus : undefined : { zone: "actions", key: returnKey });
        }
        if (deferredDetails.has(current) && (current.kind === "item" || current.kind === "audiobook") && current.data?.details?.panel === undefined && current.data?.details?.alert === undefined && !current.data?.details?.busy && !current.data?.details?.preparingPlay && !foreground.busy()) queueMicrotask(() => recoverCachedRoute(current));
    };

    const createAudiobookDetails = (current: Extract<Route, { kind: "audiobook" }>, book: Audiobook): DetailsState => {
        const details = new DetailsState(
            audiobookItemDetail(book),
            session,
            returnKey => detailsChanged(current, returnKey),
            (value, signal) => refreshWatched(current, value, signal),
            personalPending,
        );
        details.presentsAlerts = true;
        details.onAudiobookRefreshed = refreshed => {
            if (current.data !== undefined) current.data.book = refreshed;
        };
        return details;
    };

    const createItemDetails = (current: Extract<Route, { kind: "item" }>, detail: ItemDetail, artwork: Readonly<Record<string, string>>): DetailsState => {
        let seasonFocus: { season: number | undefined; revision: number } | undefined;
        const details = new DetailsState(detail, session, (audioClosed) => {
            if (details.series?.focusSelectedEpisode && seasonFocus?.season !== details.series.seasonNumber) {
                seasonFocus = { season: details.series.seasonNumber, revision: inputRevision };
            }
            if (details.series?.focusSelectedEpisode && details.series.episodes !== undefined) {
                details.series.focusSelectedEpisode = false;
                const episode = details.series.entryEpisode;
                const enter = seasonFocus?.revision === inputRevision;
                seasonFocus = undefined;
                if (top() === current && enter && episode !== undefined) { render({ zone: "seasons", key: `season:${details.series.seasonNumber}` }); return; }
            }
            detailsChanged(current, audioClosed);
        }, (value, signal) => refreshWatched(current, value, signal), personalPending, translations, () => resolutionCap.quality, signal => resolutionCap.ready(signal), artwork);
        details.presentsAlerts = true;
        details.onNotInterested = noteNotInterested;
        details.notInterestedStore = notInterestedStore;
        details.readStamp = readStamps.get(current) ?? 0;
        resolutionCap.ensure();
        return details;
    };

    const invalidateWatched = (current: Route, detail: ItemDetail): void => {
        cache.invalidate();
        // Even a lost or cancelled answer may have committed; reread covered routes on return.
        browseStack.publish({
            kind: "title.watched",
            id: detail.id,
            type: detail.type,
            seriesId: detail.type === "series" ? detail.id : detail.seriesId,
            seasonNumber: detail.seasonNumber,
            source: current,
        });
    };

    const refreshWatched = async (current: Route, detail: ItemDetail, signal: AbortSignal): Promise<void> => {
        invalidateWatched(current, detail);
        if (current.kind === "season") {
            const episodes = await read(operations.listSeasonEpisodes(current.seriesId, current.seasonNumber, await episodeArtworkWhenKnown()), signal);
            if (signal.aborted || top() !== current || current.data === undefined) return;
            current.data.episodes = episodes;
        }
        if (current.kind === "item" && current.data?.detail.type === "movie") current.data.boxSet?.start();
        if (current.kind === "item" && current.data?.details?.series !== undefined) {
            const series = current.data.details.series;
            const season = series.seasonNumber;
            if (season !== undefined) {
                const episodes = await read(operations.listSeasonEpisodes(current.id, season, await episodeArtworkWhenKnown()), signal);
                if (signal.aborted || top() !== current) return;
                series.replace(season, episodes);
            }
        }
        current.stale = false;
    };

    const loadSection = (current: Route, quiet: boolean, append = false): boolean => {
        if (!isSectionRoute(current)) return false;
        const catalog = sectionCatalog(current);
        const mediaType = current.kind === "homeSection" ? undefined : libraryScope(current.library).type;
        // Section order is server-owned; this source rejects type and sort overlays.
        const query: CatalogQueryRequest = current.kind === "homeSection"
            ? { source: "section", scope: "home", section_id: current.id }
            : librarySectionQuery(current.library.id, current.source.id);
        load(current, signal => readSectionCatalog(catalog.snapshot, append, async (cursor, limit) => {
            const page = await read(operations.queryCatalogItems({ ...query, limit, ...(cursor === undefined ? {} : { cursor }) }), signal);
            const items = page.items.filter(card => destinationOf(card) !== undefined && (mediaType === undefined || mediaType === "video" || mediaType === card.type || (mediaType === "series" && card.type === "episode")));
            return { ...page, items, totalExact: page.totalExact && items.length === page.items.length };
        }, signal), snapshot => {
            catalog.snapshot = snapshot;
            current.pages.page = snapshot.page;
            return host.focused() ?? current.focus;
        }, quiet);
        render(host.focused());
        return true;
    };

    const loadBrowse = (current: Extract<Route, { kind: "library" }>, quiet = false, append = false): void => {
        const state = current.discovery;
        if (state === undefined || state.mode !== "Browse") return;
        void probeShuffles();
        if (!append) void probeRatingSources();
        if (!state.facetsRequested) {
            state.filter = browsePrefs.saved(current.library) ?? state.filter;
            state.facetsRequested = true;
            void session.call({ ...operations.getCatalogFilters({ library_id: current.library.id }), profileScoped: true, signal: requestsController.signal }).then(filters => {
                if (torn || current.discovery !== state) return;
                state.facets = filters;
                if (state.data !== undefined) state.data = { ...state.data, filters };
                if (!playing && top() === current) render(host.focused());
            }, () => undefined);
        }
        const query = browseQuery(state.filter, current.library, 100);
        if (append) browseAppends.add(current); else browseAppends.delete(current);
        load(current, async signal => {
            const snapshot = await readSectionCatalog(state.snapshot, append, async cursor => read(operations.queryCatalogItems({ ...query, ...(cursor === undefined ? {} : { cursor }) }), signal), signal);
            if (snapshot.unavailable) throw new ApiError({ kind: "http", status: 404, retryAfterSeconds: undefined });
            let emptyReason: DiscoveryState["emptyReason"] = "libraryEmpty";
            if (snapshot.page.items.length === 0 && (query.groups !== undefined || query.name_prefix !== undefined)) {
                // BrowseEmptyReason.classify (BrowseEmptyReason.swift:20-24): a failed check keeps the filter message.
                emptyReason = await read(operations.queryCatalogItems({ ...libraryScope(current.library), limit: 1 }), signal).then(probe => probe.items.length > 0 ? "noFilterMatches" : "libraryEmpty", (error: unknown) => {
                    if (error instanceof ApiError && error.aborted) throw error;
                    return "noFilterMatches";
                });
            }
            return { snapshot, emptyReason };
        }, result => {
            state.snapshot = result.snapshot; state.emptyReason = result.emptyReason;
            state.data = { sections: [], collections: undefined, filters: state.facets };
            current.pages.page = result.snapshot.page;
            return host.focused() ?? current.focus;
        }, quiet);
        render(host.focused());
    };
    const loadPersonal = (current: Extract<Route, { kind: "personal" }>, quiet: boolean, append: boolean): void => {
        const previous = personalSnapshots.get(current);
        load(current, async signal => {
            const audiobooksEnabled = audiobooksInSearch();
            const activeFilter = resolvePersonalFilter(current.filter, audiobooksEnabled);
            const filterChanged = activeFilter !== current.filter;
            current.filter = activeFilter;
            if (filterChanged) personalSnapshots.delete(current);
            const effectiveAppend = append && !filterChanged;
            const effectivePrevious = filterChanged ? undefined : previous;
            const otherFilters = current.source === "favorites"
                ? availablePersonalFilters("favorites", audiobooksEnabled).filter(candidate => candidate !== activeFilter)
                : [];
            let elsewhere = effectiveAppend ? current.elsewhere === true : false;
            // The personal query stays at its fenced page size. readSectionCatalog still appends that page when the end is on screen.
            const snapshot = await readSectionCatalog(
                effectivePrevious,
                effectiveAppend,
                async cursor => read(hideAudiobooks(readPersonalPage(current.source, activeFilter, cursor, rawItems => {
                    if (!elsewhere && otherFilters.length > 0 && rawItems.some(card => otherFilters.some(other => matchesPersonalFilter(card, other)))) {
                        elsewhere = true;
                    }
                }), withoutAudiobookCards), signal),
                signal,
            );
            if (snapshot.unavailable) throw new ApiError({ kind: "http", status: 404, retryAfterSeconds: undefined });
            return { snapshot, elsewhere };
        }, ({ snapshot, elsewhere }) => {
            const focus = host.focused();
            const oldItems = current.pages.page?.items ?? [];
            const oldIndex = oldItems.findIndex(item => item.id === focus?.key);
            current.elsewhere = elsewhere;
            current.error = undefined;
            current.pendingIndex = undefined;
            personalSnapshots.set(current, snapshot);
            current.pages.page = snapshot.page;
            current.pages.index = 0;
            current.pages.cursors = [undefined, snapshot.page.nextCursor];
            if (focus?.zone === "grid" && oldIndex >= 0 && !snapshot.page.items.some(item => item.id === focus.key)) {
                const nearby = snapshot.page.items[Math.min(oldIndex, snapshot.page.items.length - 1)];
                if (nearby !== undefined) return { zone: "grid", key: nearby.id };
            }
            return focus;
        }, quiet || current.pages.page !== undefined);
    };
    const morePersonal = (current: Extract<Route, { kind: "personal" }>): void => {
        if (torn || playing || top() !== current || foreground.busy() || cardActions.active || settingsScreen !== undefined || current.failure !== undefined || current.pages.page?.nextCursor === undefined) return;
        loadPersonal(current, true, true);
    };
    const moreBrowse = (current: Extract<Route, { kind: "library" }>): void => {
        if (torn || playing || top() !== current || foreground.busy() || cardActions.active || settingsScreen !== undefined || current.discovery?.panel !== undefined || shuffleFailure?.route === current || current.failure !== undefined || current.discovery?.snapshot?.page.nextCursor === undefined) return;
        loadBrowse(current, true, true);
    };
    const changeBrowse = (current: Extract<Route, { kind: "library" }>, change: BrowseChange): void => {
        const state = current.discovery;
        if (torn || playing || top() !== current || state?.mode !== "Browse") return;
        if (change.preserve !== undefined) { browsePrefs.setPreserve(current.library, change.preserve); if (change.preserve) browsePrefs.save(current.library, state.filter); }
        if ("panel" in change) state.panel = change.panel;
        if (change.filter !== undefined) {
            const nextFilter = withValidSort(current.library.type, change.filter);
            const changed = JSON.stringify(browseQuery(nextFilter, current.library, 100)) !== JSON.stringify(browseQuery(state.filter, current.library, 100));
            state.filter = nextFilter;
            browsePrefs.save(current.library, state.filter);
            if (changed) {
                state.snapshot = undefined; current.pages = newPages(); current.failure = undefined;
                loadBrowse(current, true);
            }
        }
        render(change.focus ?? host.focused());
    };

    const loadRoute = (current: Route, quiet = false): void => {
        if (loadSection(current, quiet)) return;
        if (current.kind === "library" && current.discovery?.mode === "Browse") { loadBrowse(current, quiet); return; }
        switch (current.kind) {
            case "requests":
                current.page.arrive("reshow");
                return;
            case "calendar": {
                const state = current.calendar;
                const focus = host.focused();
                const oldShelf = state.data?.days.find(day => day.date === focus?.zone);
                const oldIndex = calendarEventKeys(oldShelf?.items ?? []).indexOf(focus?.key ?? "");
                const entryRevision = inputRevision;
                load(current, async signal => {
                    prepareCalendar(current);
                    const start = state.start, timezone = state.timezone;
                    if (start === undefined || timezone === undefined) throw new CalendarTimezoneError("Could not read this TV’s timezone. Try again.");
                    const query = { start, end: shiftDay(start, 6), timezone, filter: state.filter };
                    const [days, libraries] = await Promise.all([
                        read(getCalendar(query), signal),
                        calendarLibrariesStale ? Promise.all([read(operations.listUserLibraries(), signal), read(operations.hiddenLibraries(), signal)]) : undefined,
                    ]);
                    // Exercise all date/time formatting before publishing the snapshot.
                    for (const day of days) for (const event of day.items) if (event.airAt !== undefined) {
                        try { new Intl.DateTimeFormat(undefined, { timeZone: timezone, hour: "2-digit", minute: "2-digit" }).format(new Date(event.airAt)); }
                        catch { throw new CalendarTimezoneError("Could not format this TV’s timezone. Try again."); }
                    }
                    return { query, days, libraries, deviceZone: deviceTimezone() };
                }, data => {
                    if (data.deviceZone !== data.query.timezone) {
                        state.timezone = data.deviceZone;
                        state.data = undefined;
                        loadRoute(current, true);
                        return host.focused();
                    }
                    const active = host.focused();
                    state.data = { query: data.query, days: data.days };
                    if (data.libraries !== undefined) {
                        knownHiddenLibraries = data.libraries[1];
                        const libraries = visibleLibraries(data.libraries[0], data.libraries[1]);
                        rememberLibraryTabs(libraries);
                        pendingHomeLibraries = libraries;
                        shell.update(libraries);
                        if (home.kind === "home" && home.data !== undefined) home.data.libraries = libraries;
                        calendarLibrariesStale = false;
                    }
                    if (state.returnToEvent) {
                        state.returnToEvent = false;
                        // A key pressed after Today started owns focus. The
                        // arriving week must not replace it.
                        if (inputRevision === entryRevision) {
                            const onShelf = data.days.some(day => day.date === active?.zone);
                            if (!onShelf) {
                                const today = localDateKey(new Date(clock.now()));
                                const populated = data.days.filter(day => day.items.length > 0);
                                const shelf = populated.find(day => day.date === today) ?? populated.find(day => day.date > today) ?? [...populated].reverse().find(day => day.date < today);
                                const key = shelf === undefined ? undefined : calendarEventKeys(shelf.items)[0];
                                if (shelf !== undefined && key !== undefined) return { zone: shelf.date, key };
                            }
                        }
                    }
                    if (active?.zone === focus?.zone && active?.key === focus?.key && oldIndex >= 0) {
                        const day = data.days.find(day => day.date === focus?.zone);
                        const keys = calendarEventKeys(day?.items ?? []);
                        if (keys.includes(active?.key ?? "")) return active;
                        const nearby = keys[Math.min(oldIndex, keys.length - 1)];
                        if (day !== undefined && nearby !== undefined) return { zone: day.date, key: nearby };
                        const next = data.days.find(day => day.date > (focus?.zone ?? "") && day.items.length > 0) ?? [...data.days].reverse().find(day => day.items.length > 0);
                        const key = calendarEventKeys(next?.items ?? [])[0];
                        if (next !== undefined && key !== undefined) return { zone: next.date, key };
                    }
                    return active;
                }, quiet);
                return;
            }
            case "resume":
                load(current, async signal => {
                    const [detail] = await Promise.all([read(operations.getCatalogItem(current.id), signal), resolutionCap.ready(signal)]);
                    if (detail.id !== current.id || (detail.type !== "movie" && detail.type !== "episode") || (current.episode === true && detail.type !== "episode")) throw new ApiError({ kind: "invalid_response", path: "resume.item" });
                    const choices = playChoices(detail, current.selection?.fileId, resolutionCap.quality);
                    if (choices === undefined) return undefined;
                    let request = current.startOver === true ? choices.fromStart : choices.resume ?? choices.fromStart;
                    if (detail.type === "episode") request = applySeriesLine({ ...request, subtitle: { kind: "auto" }, ...current.selection }, current.seriesLine);
                    request = withStartAudioLanguage(request, detail.versions.find(file => file.fileId === request.fileId));
                    if (signal.aborted) throw new DOMException("Aborted", "AbortError");
                    return detail.type === "episode" && current.startOver !== true ? { ...request, startSeconds: await freshPlayPosition(session, request, clock, signal) } : request;
                }, request => {
                    if (request === undefined) { current.failure = "No playable version is available for this title."; return; }
                    // Discard the resolution route before handing off so returning cannot replay it.
                    browseStack.popDiscard();
                    render(top()?.focus);
                    handoff(request);
                });
                return;
            case "person":
                current.person.arrive("reshow");
                return;
            case "homeSection":
                loadPage(current, current.pages, current.pendingIndex ?? current.pages.index, quiet);
                return;
            case "personal":
                loadPersonal(current, quiet, false);
                return;
            case "for_you":
                presentation.ensure();
                load(current, signal => read(operations.recommendations(homeArtworkQuery(imageCapability, window.devicePixelRatio)), signal), sections => {
                    current.data = sections;
                    presentEnrichment(sections, true);
                }, quiet);
                return;
            case "home": {
                pendingHomeRefusal = undefined;
                presentation.ensure();
                const artworkQuery = homeArtworkQuery(imageCapability, window.devicePixelRatio);
                if (current.kind === "home") readHomeLibraries(current);
                const token = ++homeLoadToken;
                homeLoadInFlight = true;
                homeRealtime?.cancelInFlightRefresh();
                load(current, signal => readHomeSections(signal, artworkQuery), sections => {
                    const focus = host.focused();
                    const libraries = pendingHomeLibraries ?? (current.kind === "home" ? current.data?.libraries : undefined) ?? [];
                    const visibleSections = filterHomeSections(current, sections);
                    current.data = { libraries, sections: visibleSections };
                    homeArtworkAttempt = artworkQuery;
                    shell.update(libraries);
                    presentEnrichment(visibleSections, false);
                    // Changed tabs replace the nav nodes, including the still-present avatar.
                    queueMicrotask(upgradeHomeArtwork);
                    return quiet || focus?.zone === "nav" ? focus : undefined;
                }, quiet, () => {
                    if (homeLoadToken === token) {
                        homeLoadInFlight = false;
                        homeRealtime?.notifyLoadSettled();
                    }
                });
                return;
            }
            case "library":
                void probeShuffles();
                if (current.library.type === "music") return;
                current.discovery ??= discoveryState();
                if (current.discovery.mode === "Recommended") presentation.ensure();
                load(current, async signal => {
                    const state = current.discovery ?? discoveryState();
                    const artworkQuery = homeArtworkQuery(imageCapability, window.devicePixelRatio);
                    const data = await readDiscovery(current.library, state.mode, spec => read(spec, signal), artworkQuery, videoScope(current.library));
                    return { data, artworkQuery };
                }, ({ data, artworkQuery }) => {
                    if (current.discovery !== undefined) {
                        const shown = allowAudiobooks ? data : { ...data, sections: withoutAudiobookRows(data.sections, audiobookLibraryIds()) };
                        current.discovery.data = shown;
                        if (current.discovery.mode === "Recommended") {
                            libraryArtworkAttempts.set(current, artworkQuery);
                            presentEnrichment(shown.sections.filter(section => section.featured !== true), false);
                            queueMicrotask(upgradeLibraryArtwork);
                        }
                    }
                }, quiet);
                return;
            case "libraryResults":
                loadPage(current, current.pages, current.pages.index, quiet);
                return;
            case "search":
                current.search.arrive("reshow");
                return;
            case "item": {
                const previousRow = current.data?.boxSet;
                const previousCollections = current.data?.collections;
                const startTitleRows = (): void => {
                    const type = current.data?.detail.type;
                    if (current.data === undefined || (type !== "movie" && type !== "series")) return;
                    for (const row of titleRowWork) row.stop();
                    titleRowWork = [];
                    const changed = (): void => { if (top() === current && !playing) render(host.focused()); };
                    if (type === "movie") {
                        const row = new BoxSetRowState(session, current.id, current.libraryId, () => titlePage.supports("boxSets"), changed);
                        row.restore(previousRow);
                        row.open = found => { if (top() === current && !playing) push(newRoute({ kind: "boxSet", id: found.boxSet.id, libraryId: found.boxSet.libraryId, title: found.boxSet.title, data: undefined })); };
                        current.data.boxSet = row;
                        titleRowWork.push(row);
                    }
                    const collections = new ItemCollectionsRowState(
                        session,
                        current.id,
                        current.libraryId,
                        () => titlePage.supports("itemCollections"),
                        changed,
                        allowAudiobooks ? undefined : read => withoutAudiobookItemCollections(read, audiobookLibraryIds()),
                    );
                    collections.restore(previousCollections);
                    collections.open = card => { if (top() === current && !playing) openCollection(card, undefined); };
                    current.data.collections = collections;
                    titleRowWork.push(collections);
                    for (const row of titleRowWork) row.start();
                };
                if (current.data?.details === undefined) stopDetails();
                const watchedRevision = current.data?.details?.watchedRevision;
                const ratingRevision = current.data?.details?.ratingRevision;
                load(current, async (signal) => {
                    // Slots follow response fields: backdrop_width also sizes a still returned in backdrop_url.
                    const artwork = detailArtworkQuery(imageCapability, window.devicePixelRatio);
                    const detail = await read(operations.getCatalogItem(current.id, artwork), signal);
                    const seasons = detail.type === "series" ? await read(operations.listSeriesSeasons(detail.id), signal) : [];
                    const episodeId = current.seriesContext?.episodeId;
                    const episode = detail.type === "series" && current.seriesContext?.seasonNumber === undefined && episodeId !== undefined
                        ? await read(operations.getCatalogItem(episodeId), signal).catch((error: unknown) => { if (error instanceof ApiError && error.status === 404) return undefined; throw error; }) : undefined;
                    return { detail, seasons, artwork, contextSeason: current.seriesContext?.seasonNumber ?? (episode?.seriesId === detail.id ? episode.seasonNumber : undefined) };
                }, (data) => {
                    const previous = current.data?.details;
                    if (previous?.panel !== undefined || previous?.busy || previous?.preparingPlay) { current.stale = true; deferredDetails.add(current); return; }
                    deferredDetails.delete(current);
                    // ItemDetailViewModel.loadDetail: "A Watched tap made while this request was in flight wins." The page keeps its
                    // played and watch state (the resume point) and the season rollups it already refreshed; the rest of the answer applies.
                    if (previous !== undefined && previous.watchedRevision !== watchedRevision) {
                        const seasons = previous.series?.seasons ?? [];
                        data = { ...data, detail: { ...data.detail, played: previous.detail.played, watch: previous.detail.watch }, seasons: seasons.length > 0 ? [...seasons] : data.seasons };
                    }
                    // ItemDetailViewModel.loadDetail: a rating change made while this read was in flight wins too.
                    if (previous !== undefined && previous.ratingRevision !== ratingRevision) data = { ...data, detail: { ...data.detail, userRating: previous.userRating } };
                    if (previous !== undefined && ((quiet && detailWork === previous && previous.changes.size > 0) || cachedDetailOwners.has(previous))) {
                        const offline = cache.isOffline(operations.getCatalogItem(current.id));
                        const detail = offline ? previous.detail : data.detail;
                        if (!offline) cachedDetailOwners.delete(previous);
                        previous.acceptDetail(detail);
                        previous.readStamp = readStamps.get(current) ?? previous.readStamp;
                        if (detail.played !== undefined) previous.values.set("watched", detail.played);
                        if (detail.type === "series") {
                            const series = previous.series;
                            series?.stop();
                            const repick = !offline && repickSeasons.delete(detail.id);
                            const season = repick ? undefined : series?.selectionChanged ? series.seasonNumber : data.contextSeason ?? series?.seasonNumber;
                            previous.series = new SeriesEpisodes(session, detail.id, data.seasons, reason => previous.warmSeriesEpisodes(reason === "load"), season, current.seriesContext?.episodeId, episodeArtworkWhenKnown);
                            previous.series.restore(repick ? undefined : series, true);
                            previous.series.start();
                        }
                        current.data = { ...data, detail, details: previous };
                        startTitleRows();
                        if (!previous.series?.selectionChanged && current.seriesContext?.episodeId === undefined && current.focus === undefined && data.contextSeason !== undefined && data.seasons.some(item => item.seasonNumber === data.contextSeason)) return { zone: "seasons", key: `season:${data.contextSeason}` };
                        return;
                    }
                    const details = createItemDetails(current, data.detail, data.artwork);
                    details.restore(previous);
                    // A cleared cache must not cut the page off from its title's earlier page, whose rating write may still be out.
                    const visited = previous === undefined ? visitedDetails.get(current.id) : undefined;
                    if (visited !== undefined) details.restoreRating(visited);
                    const repick = repickSeasons.delete(data.detail.id);
                    if (data.detail.type === "series") details.series = new SeriesEpisodes(session, data.detail.id, data.seasons, reason => details.warmSeriesEpisodes(reason === "load"), repick ? previous === undefined ? data.contextSeason : undefined : previous?.series?.seasonNumber ?? data.contextSeason ?? (current.seriesContext === undefined ? seriesSeasons.get(data.detail.id) : undefined), current.seriesContext?.episodeId, episodeArtworkWhenKnown);
                    details.series?.restore(repick ? undefined : previous?.series, true);
                    details.restoreSeasonStates(previous);
                    details.focusedEpisodeId ??= current.seriesContext?.episodeId;
                    details.entryEpisodeId = current.seriesContext?.episodeId;
                    details.related = quiet ? previous?.related : undefined;
                    stopDetails();
                    current.data = { ...data, details };
                    detailWork = details;
                    details.start();
                    if (details.related !== undefined) details.loadRelated();
                    startTitleRows();
                    const season = data.contextSeason;
                    if (current.seriesContext?.episodeId === undefined && current.focus === undefined && season !== undefined && data.seasons.some(item => item.seasonNumber === season)) return { zone: "seasons", key: `season:${season}` };
                }, quiet);
                return;
            }
            case "audiobook": {
                const had = current.data !== undefined;
                if (current.data?.details === undefined) stopDetails();
                const watchedRevision = current.data?.details?.watchedRevision;
                load(current, signal => read(operations.getAudiobook(current.id), signal), book => {
                    const previous = current.data?.details;
                    if (previous?.busy || previous?.alert !== undefined) { current.stale = true; deferredDetails.add(current); return; }
                    const restored = previous ?? visitedDetails.get(current.id);
                    deferredDetails.delete(current);
                    if (previous !== undefined && previous.watchedRevision !== watchedRevision) {
                        const played = previous.detail.played ?? book.played;
                        book = { ...book, played, ...(played ? { position: 0 } : {}) };
                    }
                    if (previous !== undefined && quiet && detailWork === previous && previous.changes.size > 0) {
                        const offline = cache.isOffline(operations.getAudiobook(current.id));
                        const nextBook = offline ? current.data!.book : book;
                        const nextDetail = audiobookItemDetail(nextBook);
                        previous.acceptDetail(nextDetail);
                        if (nextDetail.played !== undefined) previous.values.set("watched", nextDetail.played);
                        current.data = { book: nextBook, details: previous };
                        if (had) return host.focused() ?? current.focus;
                        return;
                    }
                    const details = createAudiobookDetails(current, book);
                    details.restore(restored);
                    stopDetails();
                    current.data = { book, details };
                    detailWork = details;
                    details.start("personal");
                    if (had) return host.focused() ?? current.focus;
                }, quiet || had);
                return;
            }
            case "boxSet": {
                const had = current.data !== undefined;
                load(current, async signal => {
                    try {
                        return await read(boxSetOperations.get(current.id, current.libraryId), signal);
                    } catch (error) {
                        if (signal.aborted || (error instanceof ApiError && error.aborted)) throw error;
                        const missing = error instanceof ApiError && error.status === 404;
                        if (!missing && current.data !== undefined) return current.data;
                        if (missing) current.data = undefined;
                        throw error;
                    }
                }, detail => {
                    current.data = detail;
                    if (had) return host.focused() ?? current.focus;
                }, quiet || had);
                return;
            }
            case "season": {
                if (current.data?.details === undefined) stopDetails();
                const watchedRevision = current.data?.details?.watchedRevision;
                load(current, async (signal) => {
                    const artwork = detailArtworkQuery(imageCapability, window.devicePixelRatio);
                    const [episodes, detail] = await Promise.all([
                        episodeArtworkWhenKnown().then(episodeArtwork => read(operations.listSeasonEpisodes(current.seriesId, current.seasonNumber, episodeArtwork), signal)),
                        current.id === undefined ? undefined : read(operations.getCatalogItem(current.id, artwork), signal).catch((error: unknown) => {
                            if (error instanceof ApiError && error.status === 404) return undefined;
                            throw error;
                        }),
                    ]);
                    return { episodes, detail, artwork };
                }, (data) => {
                    const previous = current.data?.details;
                    if (previous?.panel !== undefined || previous?.busy || previous?.preparingPlay) { current.stale = true; deferredDetails.add(current); return; }
                    deferredDetails.delete(current);
                    // As the item route: a watched readback after this read was sent wins, and the episodes it refreshed are newer than these.
                    if (previous !== undefined && previous.watchedRevision !== watchedRevision && current.data !== undefined) {
                        data = { ...data, episodes: current.data.episodes, detail: data.detail && { ...data.detail, played: previous.detail.played, watch: previous.detail.watch } };
                    }
                    if (previous !== undefined && data.detail !== undefined) {
                        previous.acceptDetail(data.detail);
                        previous.readStamp = readStamps.get(current) ?? previous.readStamp;
                        if (data.detail.played !== undefined) previous.values.set("watched", data.detail.played);
                        current.data = { ...data, details: previous };
                        detailWork = previous;
                        previous.start();
                        return;
                    }
                    stopDetails();
                    current.data = data;
                    if (data.detail !== undefined) {
                        const details = new DetailsState(data.detail, session, (audioClosed) => detailsChanged(current, audioClosed), (detail, signal) => refreshWatched(current, detail, signal), personalPending, translations, () => resolutionCap.quality, signal => resolutionCap.ready(signal), data.artwork);
                        details.presentsAlerts = true;
                        details.onNotInterested = noteNotInterested;
                        details.notInterestedStore = notInterestedStore;
                        details.readStamp = readStamps.get(current) ?? 0;
                        resolutionCap.ensure();
                        details.restore(previous);
                        current.data.details = details;
                        detailWork = details;
                        details.start();
                    }
                    if (current.focus === undefined && current.episodeId !== undefined && data.episodes.some(episode => episode.id === current.episodeId)) return { zone: "episodes", key: current.episodeId };
                }, quiet);
                return;
            }
        }
    };

    const recordPage = (pages: Pages, index: number, page: CatalogPage): void => {
        const inexact = index === 0 ? !page.totalExact : pages.inexact === true || !page.totalExact;
        const counts = (pages.counts ?? []).slice(0, index);
        counts[index] = page.items.length;
        pages.inexact = inexact;
        pages.counts = counts;
        pages.page = inexact && page.totalExact ? { ...page, totalExact: false } : page;
        pages.index = index;
        pages.cursors = [...pages.cursors.slice(0, index + 1), page.nextCursor];
    };

    const loadPage = (current: Route, pages: Pages, index: number, quiet = false): void => {
        if (current.kind === "homeSection") {
            current.pendingIndex = index;
            load(current, signal => read(operations.queryCatalogItems({ source: "section", scope: "home", section_id: current.id, limit: PAGE_SIZE, ...(pages.cursors[index] === undefined ? {} : { cursor: pages.cursors[index] }) }), signal), page => {
                recordPage(pages, index, page);
                current.pendingIndex = undefined;
            }, quiet || pages.page !== undefined);
            return;
        }
        if (current.kind === "libraryResults") {
            load(current, async signal => {
                const cursor = pages.cursors[index];
                const source = current.source;
                if (source.kind === "section") {
                    return read(operations.queryCatalogItems({ ...librarySectionQuery(current.library.id, source.id), limit: PAGE_SIZE, ...(cursor === undefined ? {} : { cursor }) }), signal);
                }
                void probeShuffles();
                const original = serverLibrary(current.library.id);
                const narrowed = original?.type === "mixed" && current.library.type !== "mixed";
                return read(operations.queryCatalogItems({
                    source: source.groupKind === "user_collections" ? "user_collection" : "library_collection",
                    collection_id: source.id, limit: 60, match: "all",
                    ...(narrowed ? libraryScope(current.library) : {}),
                    ...(cursor === undefined ? {} : { cursor }),
                }), signal);
            }, page => {
                recordPage(pages, index, page);
            }, quiet || pages.page !== undefined);
            return;
        }
    };

    input.addEventListener("input", () => {
        const current = top();
        if (current?.kind === "search") current.search.setQuery(input.value);
    });
    input.addEventListener("blur", () => {
        const current = top();
        if (current?.kind === "search") current.search.blurInput();
    });
    input.addEventListener("keydown", (event) => {
        const current = top();
        // The TV keyboard's Done key, or Enter on a desktop keyboard: search now.
        if (current?.kind === "search" && (event.keyCode === 65376 || event.key === "Enter") && input.value !== "") {
            current.search.submit(input.value, event.keyCode === 65376);
        }
    });

    const pop = (): void => {
        const removed = browseStack.pop();
        if (removed?.kind === "notifications") shell.restoreNotificationsFocus();
        if (options.onWatchPartyContext !== undefined) queueMicrotask(flushPendingWatchPartyContext);
    };
    const push = (next: Route, focus?: FocusTarget): void => browseStack.push(next, focus);
    /** A personal collection's page is read by collection id alone, so no library stands behind it. */
    const NO_LIBRARY: UserLibrary = { id: "", name: "", type: "unknown", sortOrder: 0 };
    /**
     * A card of a row of collections (TVCollectionsRow.swift): a server collection opens in its library, the page's own when it has one, so
     * a library page's Movies or Series tab keeps narrowing it; a personal collection opens its own page, read without a library.
     * The page reads its titles by collection id, so a library the viewer cannot list stands in by id alone.
     */
    const openCollection = (card: SectionCollectionCard, page: UserLibrary | undefined): void => {
        if (!allowAudiobooks && card.source === "library" && card.libraryId !== undefined && audiobookLibraryIds().has(card.libraryId)) return;
        const personal = card.source === "user";
        const libraryId = card.libraryId ?? "";
        const library: UserLibrary = personal ? NO_LIBRARY : page?.id === libraryId ? page : serverLibrary(libraryId) ?? { id: libraryId, name: "", type: "unknown", sortOrder: 0 };
        push(newRoute({ kind: "libraryResults", library, title: card.title, source: { kind: "collection", id: card.id, groupKind: personal ? "user_collections" : "admin" }, pages: newPages() }));
    };

    /** push() without keeping the top page: Back from the new page returns to the one beneath. */
    const replaceTop = (next: Route): void => { browseStack.replaceTop(next); };

    const showRoute = (current: Route, focus: FocusTarget | undefined, arrival: Arrival = "push"): void => {
        if (current === home && pendingHomeRefusal !== undefined && !isHomeOverlayOpen()) {
            const refusal = pendingHomeRefusal;
            syncHomeRealtime();
            applyHomeRefusal(refusal.error, refusal.libraries);
            homeRealtime?.notifyOverlayClosed();
            return;
        }
        if (current.kind === "home" && current.data === undefined) {
            const sections = cache.peek(operations.listHomeSections());
            if (sections !== undefined) {
                const libraries = cache.peek(operations.listUserLibraries()) ?? [];
                current.data = { sections: filterHomeSections(current, sections), libraries: visibleLibraries(libraries, cache.peek(operations.hiddenLibraries()) ?? []) };
                shell.update(current.data.libraries);
                current.stale = true;
            }
        } else if (current.kind === "for_you" && current.data === undefined) {
            // RecommendationsViewModel.init shows cached rows at once; with none, the page loads.
            const cached = cache.peek(operations.recommendations());
            if ((browsableRows(cached)?.length ?? 0) > 0) {
                current.data = cached;
                current.stale = true;
            }
        } else if (current.kind === "item" && current.data === undefined) {
            const cached = cache.peek(operations.getCatalogItem(current.id));
            const previous = visitedDetails.get(current.id);
            const detail = cached === undefined ? undefined : previous?.detail ?? cached;
            if (detail !== undefined) {
                const seasons = cache.peek(operations.listSeriesSeasons(current.id)) ?? [];
                const details = createItemDetails(current, detail, detailArtworkQuery(imageCapability, window.devicePixelRatio));
                details.restore(previous);
                if (detail.type === "series") details.series = new SeriesEpisodes(session, detail.id, seasons, reason => details.warmSeriesEpisodes(reason === "load"), current.seriesContext?.seasonNumber ?? (current.seriesContext === undefined ? seriesSeasons.get(current.id) : undefined), current.seriesContext?.episodeId, episodeArtworkWhenKnown);
                details.series?.restore(previous?.series, false, true);
                if (detail.type === "series") { details.focusedEpisodeId = current.seriesContext?.episodeId; details.entryEpisodeId = current.seriesContext?.episodeId; }
                current.data = { detail, seasons, details };
                cachedDetailOwners.add(details);
                current.stale = true;
            }
        }
        if (current.kind === "calendar") {
            try { prepareCalendar(current); }
            catch (error) { current.failure = error instanceof Error ? error.message : "Could not read this TV’s timezone. Try again."; }
        }
        if (current.kind === "search") {
            input.value = current.search.snapshot().query;
        }
        requests.setVisible(current.kind === "requests" ? current.page : undefined);
        syncHomeRealtime();
        homeDetails.suspend();
        render(focus);
        if (current.kind === "notifications") {
            current.inbox.arrive();
            return;
        }
        if (current.kind === "person") {
            if (current.stale) {
                current.person.markStale();
                current.stale = false;
            }
            current.person.arrive(arrival);
            return;
        }
        if (current.kind === "search") {
            if (current.stale) {
                current.search.markStale();
                current.stale = false;
            }
            current.search.arrive(arrival, focus);
            return;
        }
        if (current.kind === "requests") {
            current.page.focus = focus ?? current.focus;
            if (current.stale) {
                current.page.markStale();
                current.stale = false;
            }
            current.page.arrive(arrival);
            return;
        }
        if ((current.kind === "item" || current.kind === "season" || current.kind === "audiobook") && current.data?.details !== undefined && (!current.stale || cachedDetailOwners.has(current.data.details) || current.kind === "audiobook")) {
            detailWork = current.data.details;
            detailWork.start(current.kind === "audiobook" ? "personal" : "full");
        }
        if (!hasData(current) || current.stale || current.failure !== undefined) {
            loadRoute(current, hasData(current));
            if (current.kind === "calendar") render(focus);
        } else if (current.kind === "item" && current.data !== undefined && (current.data.boxSet !== undefined || current.data.collections !== undefined)) {
            // push() stopped these reads. The cached title is not loaded again, so start them once.
            titleRowWork = [current.data.boxSet, current.data.collections].filter(row => row !== undefined);
            for (const row of titleRowWork) row.start();
        } else if ((current.kind === "home" || current.kind === "for_you") && current.data !== undefined) {
            const sections = current.kind === "home" ? current.data.sections : current.data;
            presentEnrichment(sections, current.kind === "for_you");
            if (current.kind === "home") upgradeHomeArtwork();
        } else if (current.kind === "library" && current.discovery?.mode === "Recommended" && current.discovery.data !== undefined) {
            presentEnrichment(current.discovery.data.sections.filter(section => section.featured !== true), false);
            upgradeLibraryArtwork();
        }
    };

    const open = (destination: Destination): void => {
        if (destination.kind === "item" && destination.fromRelated === true) {
            // AppRouter.relatedTitleStep: the title on screen does nothing; from a page a related pick
            // opened, the title under it goes back and any other replaces the top page.
            // A related season or episode opens its series with a context, so the context is part of the title.
            // An episode id names the title on its own; the season number is optional on a card.
            const shows = (route: Route | undefined): boolean => {
                if (route?.kind !== "item" || route.id !== destination.id) return false;
                const here = route.seriesContext, there = destination.seriesContext;
                if (here?.episodeId !== undefined || there?.episodeId !== undefined) return here?.episodeId === there?.episodeId;
                return here?.seasonNumber === there?.seasonNumber;
            };
            const entries = browseStack.entries();
            const current = top(), start = entries[entries.length - 2];
            if (shows(current)) return;
            if (current?.kind === "item" && current.fromRelated === true) {
                if (shows(start)) { pop(); return; }
                host.forgetVisit(`item:${destination.id}`);
                replaceTop(newRoute({ kind: "item", id: destination.id, title: destination.title, ...(destination.seriesContext === undefined ? {} : { seriesContext: destination.seriesContext }), ...(destination.seed === undefined ? {} : { seed: destination.seed }), fromRelated: true, data: undefined }));
                return;
            }
        }
        if (destination.kind === "item") host.forgetVisit(`item:${destination.id}`);
        if (destination.kind === "person") {
            host.forgetVisit(`person:${destination.id}`);
            let personRoute!: Extract<Route, { kind: "person" }>;
            personRoute = newRoute({
                kind: "person",
                id: destination.id,
                title: destination.title,
                person: createPerson({
                    id: destination.id,
                    title: destination.title,
                    session,
                    clock,
                    focus: focusReader,
                    foreground,
                    isBlocked: () => playing || cardActions.active || requestMenu.active || settingsScreen !== undefined,
                    onChange: paint => {
                        if (!torn && !playing && !cardActions.active && !requestMenu.active && settingsScreen === undefined && top() === personRoute) {
                            render(paint?.focus);
                        }
                    },
                }),
            }) as Extract<Route, { kind: "person" }>;
            push(personRoute);
            return;
        }
        if (destination.kind === "audiobook") { if (!allowAudiobooks) return; push(newRoute({ kind: "audiobook", id: destination.id, title: destination.title, ...(destination.seed === undefined ? {} : { seed: destination.seed }), data: undefined })); return; }
        push(destination.kind === "item"
            ? newRoute({ kind: "item", id: destination.id, title: destination.title, ...(destination.seriesContext === undefined ? {} : { seriesContext: destination.seriesContext }), ...(destination.seed === undefined ? {} : { seed: destination.seed }), ...(destination.fromRelated === true ? { fromRelated: true } : {}), ...(destination.libraryId === undefined ? {} : { libraryId: destination.libraryId }), data: undefined })
            : newRoute({ kind: "season", ...(destination.id === undefined ? {} : { id: destination.id }), ...(destination.episodeId === undefined ? {} : { episodeId: destination.episodeId }), seriesId: destination.seriesId, seasonNumber: destination.seasonNumber, title: destination.title, data: undefined }));
    };

    const play = (request: PlayRequest): void => {
        activeSection?.stop();
        if (activeBrowse !== undefined) stopFeed(activeBrowse);
        const current = top();
        if (current === undefined || torn || playing) return;
        const details = current.kind === "item" || current.kind === "season" ? current.data?.details : undefined;
        if (request.episode === true && details?.episodePreferencesBlocked) return;
        const focus = host.focused();
        if (details === undefined) handoff(request);
        else {
            foreground.abort();
            detailWork = details;
            details.start();
            const playbackState = details.nextEpisodeState?.detail.id === request.contentId ? details.nextEpisodeState : details;
            playbackState.preparePlay(request, clock, resolved => {
                if (resolved.episode === true && details.episodePreferencesBlocked) { playbackState.deferPlay(request); return; }
                handoff(resolved, focus);
            });
        }
    };

    const hideForOverlay = (onEntered: () => void, focus?: FocusTarget): void => {
        const current = top();
        if (current === undefined || torn || playing) {
            return;
        }
        current.focus = focus ?? host.focused();
        stopDetails();
        playing = true;
        syncHomeRealtime();
        // Theme audio is gone before the player opens AVPlay.
        syncThemeMusic();
        cancelCalendarDay();
        host.holdVisit();
        shell.hide();
        host.stop();
        container.hidden = true;
        onEntered();
    };

    const handoff = (request: PlayRequest, focus?: FocusTarget): void => {
        hideForOverlay(() => options.onPlay(request), focus);
    };

    const handoffAudiobook = (request: AudiobookPlayRequest, focus?: FocusTarget): void => {
        const onPlay = options.onPlayAudiobook;
        if (onPlay === undefined) return;
        hideForOverlay(() => onPlay(request), focus);
    };

    const coverBrowse = (open: (back: () => void) => void, focus?: FocusTarget): void => {
        host.holdVisit();
        shell.hide();
        host.stop();
        container.hidden = true;
        playing = true;
        syncHomeRealtime();
        syncThemeMusic();
        open(() => {
            if (torn) return;
            playing = false;
            root.appendChild(container);
            container.hidden = false;
            host.listen();
            reconcileLanguage(false);
            const current = top();
            if (current !== undefined) showRoute(current, focus ?? tabFocus(current));
        });
    };
    const chooseProfile = (): void => {
        teardown();
        options.onChooseProfile();
    };

    let lastRoot: { readonly route: Route; readonly viewName: string; readonly baseZones: readonly Zone[] } | undefined;

    const render = (focus?: FocusTarget): void => {
        // Focus that a render moves itself is not a viewer's move.
        try { draw(focus); } finally { renderedInteractions = interactions; }
    };

    const syncOfflineRefresh = (current: Route): void => {
        cancelOfflineRefresh();
        if (offlineRefreshRoute !== current) offlineRefreshAt = undefined;
        offlineRefreshRoute = current;
        if (routeOffline(current) || deferredDetails.has(current)) {
            // Optional response repaints must not postpone an already scheduled recovery.
            offlineRefreshAt ??= clock.now() + 15000;
            cancelOfflineRefresh = clock.schedule(() => recoverCachedRoute(current), Math.max(0, offlineRefreshAt - clock.now()));
        } else offlineRefreshAt = undefined;
    };

    const refreshChrome = (focus?: FocusTarget): void => {
        const current = top();
        if (!torn && !playing && settingsScreen === undefined && !foreground.busy() && !cardActions.active && !requestMenu.active
            && current !== undefined && current === lastRoot?.route && host.name === lastRoot.viewName
            && !(current.kind === "library" && current.discovery?.panel !== undefined) && shuffleFailure?.route !== current) {
            syncOfflineRefresh(current);
            host.updateZones(shell.syncChrome(lastRoot.baseZones), focus);
            if (!shell.confirmationOpen) notifyHomeOverlayClosed();
            return;
        }
        render(focus);
        if (!shell.confirmationOpen) notifyHomeOverlayClosed();
    };

    const draw = (focus?: FocusTarget): void => {
        syncThemeMusic();
        activeSection?.stop();
        if (activeBrowse !== undefined) stopFeed(activeBrowse);
        activeSection = undefined;
        activeBrowse = undefined;
        cancelCalendarDay();
        const current = top();
        if (current === undefined || torn || playing || cardActions.active || requestMenu.active || settingsScreen !== undefined) {
            return;
        }
        // A card-change failure that arrived while another owner held the screen shows once this render settles.
        queueMicrotask(() => cardActions.showDeferredAlert());
        if (current.kind === "calendar") {
            const midnight = new Date(clock.now());
            midnight.setHours(24, 0, 0, 0);
            cancelCalendarDay = clock.schedule(() => render(host.focused()), midnight.getTime() - clock.now());
        }
        shell.setAvatar(profileName, profileAvatarUrl, context.baseUrl, profileAvatarText);
        const gridColumns = presentation.posterScale > 1 ? 5 : 6;
        const handlers = {
            ...baseHandlers,
            busy: foreground.busy(),
            gridColumns,
            ratingSources: shownRatingSources,
            shuffle: (current.kind === "library" || (current.kind === "libraryResults" && current.source.kind === "collection")) && canShuffle(current)
                ? { starting: shuffleStarting, failure: shuffleFailure?.route === current ? shuffleFailure.text : undefined, start: startShuffle, dismiss: () => { shuffleFailure = undefined; render({ zone: "controls", key: "shuffle" }); } }
                : undefined,
        };
        container.classList.toggle("section-catalog", isSectionRoute(current));
        const browsing = current.kind === "library" && current.discovery?.mode === "Browse";
        container.classList.toggle("library-browse", browsing);
        container.classList.toggle("personal-lists", current.kind === "personal" && current.source !== "history");
        container.classList.toggle("personal-history", current.kind === "personal" && current.source === "history");
        container.classList.toggle("requests-scene", current.kind === "requests");
        container.classList.toggle("watch-party-scene", current.kind === "watchParty");
        container.classList.toggle("search-scene", current.kind === "search");
        // SearchView.searchPrompt: the field names audiobooks only while they take part in Search.
        if (current.kind === "search") {
            const prompt = translate(audiobooksInSearch() ? "search.fieldPrompt.audiobooks" : "search.fieldPrompt.video");
            input.placeholder = prompt;
            searchLabel.textContent = prompt;
            searchTitle.textContent = translate("search.title");
        }
        container.classList.toggle("details-series-scene", current.kind === "item" && current.data?.detail.type === "series");
        container.classList.toggle("requests-hub", current.kind === "requests" && current.page.root);
        if (browsing) activeBrowse = current.pages;
        const feedOwner = current.kind === "personal" ? current.pages : current.kind === "person" ? current.person.snapshot().feedKey : current.kind === "search" ? current.search.snapshot().feedKey : undefined;
        if (feedOwner !== undefined) {
            if (activePersonal !== undefined && activePersonal !== feedOwner) stopFeed(activePersonal);
            activePersonal = feedOwner;
        } else if (activePersonal !== undefined) {
            stopFeed(activePersonal);
            activePersonal = undefined;
        }
        if (isSectionRoute(current)) activeSection = sectionCatalog(current);
        const view = current.kind === "notifications"
            ? current.inbox.view(context.baseUrl, clock.now(), pop, item => {
                const id = item.seriesId || item.episodeId;
                if (id) {
                    const seriesContext = item.seriesId && (item.episodeId !== undefined || item.seasonNumber !== undefined)
                        ? { seasonNumber: item.seasonNumber, episodeId: item.episodeId }
                        : undefined;
                    open({ kind: "item", id, title: item.seriesTitle || item.episodeTitle || "", ...(seriesContext === undefined ? {} : { seriesContext }) });
                } else if (item.libraryId) {
                    const library = serverLibrary(item.libraryId) ?? { ...NO_LIBRARY, id: item.libraryId };
                    push(newRoute({ kind: "library", library, pages: newPages() }));
                }
            })
            : current.kind === "requests"
            ? requestsView(current.page, {
                baseUrl: context.baseUrl,
                back: pop,
                signIn: options.onSignOut,
                open: openRequests,
                openCatalog: (id, title) => open({ kind: "item", id, title }),
                menu: record => openRequestMenu(current, record),
            })
            : current.kind === "search"
            ? globalSearchView(current.search, {
                context,
                gridColumns: handlers.gridColumns,
                searchHead,
                input,
                back: pop,
                signIn: options.onSignOut,
                openBoxSet: (id, libraryId, title) => push(newRoute({ kind: "boxSet", id, libraryId, title, data: undefined })),
                openRequestMedia: title => push(newRoute({ kind: "requests", page: requests.open({ kind: "media", title }) })),
                openCatalogItem: (id, title) => push(newRoute({ kind: "item", id, title, data: undefined })),
            })
            : current.kind === "person"
            ? personFilmographyView(current.person, {
                context,
                gridColumns,
                back: pop,
                signIn: options.onSignOut,
            })
            : activeSection !== undefined && isSectionRoute(current)
            ? activeSection.view(current, context, foreground.busy(), pop, () => retry(current), () => {
                if (top() !== current || torn || playing || foreground.busy() || cardActions.active || settingsScreen !== undefined || current.failure !== undefined || current.pages.page?.nextCursor === undefined) return;
                loadSection(current, true, true);
            }, options.onSignOut) : routeView(current, handlers);
        // Watch Party is a full-screen page, as on tvOS: Apple pushes it, and its shell draws the bar only while the stack is empty.
        const rootRoute = current.kind === "home" || current.kind === "for_you" || current.kind === "library" || (current.kind === "personal" && current.source !== "history") || current.kind === "calendar" || isHubRoot(current);
        syncOfflineRefresh(current);
        if (rootRoute) {
            const selected = tabFocus(current).key;
            // Apple's HomeView with no sections shows only EmptyStateView: no marquee, and no remembered card replayed into it.
            const preview = (current.kind === "home" && current.data !== undefined && !view.zones.some(zone => zone.id === "empty")) || (current.kind === "for_you" && (shownRows(current)?.length ?? 0) > 0) || (current.kind === "library" && current.library.type !== "music" && (current.discovery?.mode ?? "Recommended") === "Recommended");
            // A marquee rest armed on remembered rows must not read their card once Home is empty.
            if (current.kind === "home" && !preview) homeDetails.suspend();
            const modal = browsing && (current.discovery?.panel !== undefined || shuffleFailure?.route === current);
            lastRoot = modal ? undefined : { route: current, viewName: view.name, baseZones: view.zones };
            const decorated = shell.decorate(view, selected, preview, modal ? () => { view.back?.(); } : current.kind === "personal" || isHubRoot(current) ? () => {
                if (host.focused()?.zone === "nav") pop();
                else render(tabFocus(current));
            } : current.kind === "library" && browseStack.entries().at(-2)?.kind === "notifications" ? pop : undefined, current.kind === "library" ? `library:${current.library.id}:${current.library.type}:${current.discovery?.mode ?? "Recommended"}` : undefined);
            // A bar-focused return does not focus a card to restore this page's hero.
            if (preview && host.name !== view.name) previews.get(current)?.();
            const nav = container.querySelector<HTMLElement>(".browse-nav");
            if (nav !== null) { nav.inert = modal || nav.inert; if (nav.inert) nav.setAttribute("aria-hidden", "true"); else nav.removeAttribute("aria-hidden"); }
            host.show({ ...decorated, ...(current.kind === "library" ? { ready: hasData(current) } : {}), ...(modal ? { zones: view.zones, back: view.back } : {}) }, focus);
        } else {
            lastRoot = undefined;
            const removedEpisodeRetry = host.focused()?.key === "retry-episodes" && !view.zones.some(zone => zone.items.some(item => item.key === "retry-episodes"));
            host.holdVisit();
            shell.hide();
            if (current.kind === "item" || current.kind === "audiobook") {
                let visitKey = detailVisits.get(current);
                if (visitKey === undefined) {
                    visitKey = `details-visit:${++detailVisitSequence}`;
                    detailVisits.set(current, visitKey);
                }
                host.show({ ...view, visitKey: `${visitKey}:${view.name}` }, focus);
            } else host.show(view, focus);
            if (removedEpisodeRetry && host.focused()?.zone === "actions") host.scrollToTop();
        }
    };

    const retry = (current: Route): void => {
        if (current.kind === "person") {
            current.person.retry();
            return;
        }
        if (current.kind === "search") {
            current.search.retry();
            return;
        }
        if (current.kind === "requests") {
            current.page.retry();
            return;
        }
        current.failure = undefined;
        current.error = undefined;
        render();
        loadRoute(current);
    };
    const openRequestMenu = (current: Extract<Route, { kind: "requests" }>, record: MediaRequest): void => {
        if (top() !== current || torn || requestMenu.active) return;
        const origin = { zone: host.focused()?.zone ?? "mine", key: record.id };
        const actions = current.page.beginMenu(record);
        if (actions === undefined) return;
        requestMenu.open({
            container,
            title: record.title,
            ...(actions.cancel ? { cancel: () => { void current.page.cancelRecord(record, origin); } } : {}),
            ...(actions.remove ? { remove: () => { void current.page.removeRecord(record, origin); } } : {}),
            onClose: () => {
                if (torn) return;
                // Capability loss may have replaced Requests with Home while the menu was open.
                if (top() === current) render(origin);
                else render(host.focused());
                notifyHomeOverlayClosed();
            },
        });
    };
    const openRequests = (source: RequestsSource): void => {
        if (!requests.capability.enabled) return;
        // The profile menu's hub is a root page under the bar, like Watchlist: the tab it opened over stays selected.
        // Opening it replaces any other profile-menu root, including itself, so one Back pair still returns to that tab.
        if (source.kind === "hub") clearPersonalRoot();
        const origin = source.kind === "hub" ? top() : undefined;
        const anchor = origin === undefined ? undefined : tabFocus(origin).key;
        push(newRoute({ kind: "requests", page: requests.open(source), ...(anchor === undefined ? {} : { anchor }) }));
        if (origin !== undefined && anchor !== undefined) origin.focus = { zone: "nav", key: anchor };
    };
    // Like Requests, Watch Party from the profile menu is a root page under the bar: the tab it opened over stays selected.
    // From Details the lobby is pushed over the title, as tvOS navigate(to: .watchParty) does, so Back returns to it.
    const openWatchParty = (choice?: MediaChoice): void => {
        if (!watchPartyOffered) return;
        if (choice === undefined) clearPersonalRoot();
        const origin = top();
        const anchor = origin === undefined || choice !== undefined ? undefined : tabFocus(origin).key;
        const hub = ensureWatchPartyHub();
        if (choice !== undefined) {
            const room = hub.state.room;
            if (room === undefined) void hub.createWithChoice(choice);
            else if (room.selfCanManageRoom && room.selectionMode === "host_pick") void hub.stage(choice);
            else void hub.suggest(choice);
        }
        const route = newRoute({ kind: "watchParty", watchParty: watchPartyScreen(hub), ...(anchor === undefined ? {} : { anchor }) });
        push(route);
        if (origin !== undefined && anchor !== undefined) origin.focus = { zone: "nav", key: anchor };
        if (choice === undefined && hub.state.room === undefined) void hub.check();
    };
    const prepareCalendar = (current: Extract<Route, { kind: "calendar" }>): void => {
        const state = current.calendar;
        let zone: string;
        try { zone = deviceTimezone(); }
        catch (error) { state.start = undefined; state.timezone = undefined; state.data = undefined; throw error; }
        if (zone !== state.timezone) {
            state.timezone = zone;
            state.start ??= calendarWeek(new Date(clock.now()))[0];
            state.selectedDay ??= localDateKey(new Date(clock.now()));
            state.data = undefined;
            current.stale = true;
        }
    };
    const calendarHandlers = (current: Extract<Route, { kind: "calendar" }>): CalendarHandlers => ({
        now: clock.now(), busy: foreground.busy(), failure: current.failure, context,
        focus: target => render(target), retry: () => retry(current), signIn: options.onSignOut, back: pop,
        change: value => {
            try { prepareCalendar(current); }
            catch (error) { current.failure = error instanceof Error ? error.message : "Could not read this TV’s timezone."; render(); return; }
            const state = current.calendar;
            if (typeof value === "string") {
                if (state.filter === value) return;
                state.filter = value;
                state.returnToEvent = false;
                try { options.publicStorage?.setItem(CALENDAR_FILTER_KEY, value); }
                catch { /* The session keeps the filter when storage is blocked. */ }
            }
            else {
                state.start = value === 0 ? calendarWeek(new Date(clock.now()))[0] : shiftDay(state.start ?? localDateKey(new Date(clock.now())), value * 7);
                state.selectedDay = value === 0 ? localDateKey(new Date(clock.now())) : state.start;
                // Today selects today. Focus stays on an event card once the week arrives; the day strip only shows the selection.
                state.returnToEvent = value === 0;
            }
            state.data = undefined;
            current.failure = undefined;
            loadRoute(current, true);
            render();
        },
    });
    const personalFilter = (current: Extract<Route, { kind: "personal" }>, filter: PersonalFilter): void => {
        if (current.filter === filter) return;
        current.filter = filter;
        personalSnapshots.delete(current);
        current.pages = newPages();
        current.pendingIndex = undefined;
        current.failure = undefined;
        current.error = undefined;
        current.elsewhere = false;
        loadRoute(current, true);
        render({ zone: "filters", key: `filter:${filter}` });
    };

    const audiobookPicker = (current: Extract<Route, { kind: "audiobook" }>, open: boolean): void => {
        if (top() !== current || (current.picker === true) === open) return;
        current.picker = open;
        render(open ? undefined : { zone: "actions", key: "chapters" });
    };

    const audiobookDescription = (current: Extract<Route, { kind: "audiobook" }>, open: boolean): void => {
        if (top() !== current || (current.description === true) === open) return;
        current.description = open;
        render(open ? undefined : { zone: "about", key: "about" });
    };

    const mode = (current: Extract<Route, { kind: "library" }>, value: LibraryMode): void => {
        if (current.discovery?.mode === value && hasData(current)) {
            host.focusDefault();
            return;
        }
        current.discovery = { ...discoveryState(), mode: value };
        current.pages = newPages();
        current.failure = undefined;
        loadRoute(current);
        render({ zone: "nav", key: current.library.type === "series" ? "series" : "movies" });
    };
    const turn = (current: Route, pages: Pages, step: -1 | 1): void => {
        const index = pages.index + step;
        // One page request at a time; a press while one is out is ignored.
        if (foreground.busy() || index < 0 || index >= pages.cursors.length || (step === 1 && pages.cursors[index] === undefined)) {
            return;
        }
        current.failure = undefined;
        loadPage(current, pages, index);
        render();
    };

    const baseHandlers = {
        context,
        focusDefault: () => host.focusDefault(),
        openSearch: () => push(makeSearchRoute()),
        push,
        openCollection,
        pop,
        play,
        playAudiobook: options.onPlayAudiobook === undefined ? undefined : (request: AudiobookPlayRequest) => { handoffAudiobook(request); },
        chooseProfile,
        retry,
        turn,
        audiobookPicker,
        audiobookDescription,
        mode,
        personalFilter,
        audiobooksEnabled: audiobooksInSearch,
        morePersonal,
        signIn: options.onSignOut,
        manageServers: options.onSwitchServer === undefined ? undefined : () => { options.onSwitchServer?.(() => render()); },
        calendar: calendarHandlers,
        browse: changeBrowse,
        more: moreBrowse,
        preserve: (route: Extract<Route, { kind: "library" }>) => browsePrefs.preserve(route.library),
    };

    const readCalendarFilter = (): ReturnType<typeof storedCalendarFilter> => {
        try { return storedCalendarFilter(options.publicStorage?.getItem(CALENDAR_FILTER_KEY)); }
        catch { return "following"; }
    };
    retryHomeLibraries = (): void => {
        const homeRoute = browseStack.root("home");
        if (homeRoute?.kind === "home") readHomeLibraries(homeRoute);
    };
    const shell = new Skyline(container, clock, (target, destinationMode) => {
        shuffleGeneration++;
        const current = top();
        if (current !== undefined) current.focus = host.focused();
        if (target === "search") {
            push(makeSearchRoute(), { zone: "field", key: "query" });
            if (current !== undefined) current.focus = tabFocus(current);
            return;
        }
        const key = typeof target === "string" ? target : `library:${target.id}:${target.type}`;
        let route = browseStack.root(key);
        if (route === undefined) {
            route = typeof target === "string"
                ? target === "for_you" ? newRoute({ kind: "for_you", data: undefined }) : newRoute({ kind: "calendar", calendar: calendarState(readCalendarFilter()) })
                : newRoute({ kind: "library", library: target, pages: newPages() });
            browseStack.setRoot(key, route);
        }
        // Apple rebuilds For You on each selection (`.id(selectedRoot)`): a new RecommendationsViewModel keeps only
        // rows to show over its new read (RecommendationsViewModel.swift:17-19, :31-36).
        if (route.kind === "for_you" && route !== current) {
            route.stale = true;
            route.focus = undefined;
            route.failure = undefined;
            route.error = undefined;
            if ((browsableRows(route.data)?.length ?? 0) === 0) route.data = undefined;
            host.forgetVisit("for_you");
        }
        if (route.kind === "library" && destinationMode !== undefined) {
            if (route === current && route.discovery?.mode === destinationMode && hasData(route)) { render(); host.focusDefault(); return; }
            route.discovery = { ...discoveryState(), mode: destinationMode };
            route.pages = newPages();
        }
        browseStack.selectRoot(
            route,
            route.focus?.zone === "nav" ? undefined : route.focus,
            route.focus === undefined || route.focus.zone === "nav",
        );
    }, {
        notifications: () => {
            if (!notifications.enabled) return;
            const inbox: NotificationsInbox = new NotificationsInbox(session, notifications, focus => {
                if (torn) return;
                shell.setNotifications(notifications.enabled ? notifications.count : undefined);
                const current = top();
                if (current?.kind === "notifications" && current.inbox === inbox) render(focus);
            });
            const route = newRoute({ kind: "notifications", inbox });
            push(route);
            void notifications.refresh();
        },
        requests: () => { host.forgetVisit("requests:hub"); openRequests({ kind: "hub" }); },
        watchParty: () => { host.forgetVisit("watchParty:hub"); openWatchParty(); },
        name: profileName,
        serverName: () => cachedBranding(options.publicStorage, context.baseUrl)?.serverName,
        settings: () => {
            const diagnostics = options.diagnostics ?? new DiagnosticsCollector({ appVersion: APP_VERSION, tvModel: "Samsung TV", serverVersion: server.server.serverVersion }, clock, options.publicStorage);
            diagnostics.setPrecedingScreen(diagnosticsScreen(top()?.kind));
            const spoilersBeforeSettings = episodeSpoilers?.settings;
            shuffleGeneration++;
            stopDetails();
            cancelCalendarDay();
            foreground.abort();
            host.holdVisit();
            shell.hide();
            host.stop();
            container.hidden = true;
            settingsScreen = mountSettings(root, session, (hiddenChanged, titleArt, rowsChanged) => {
                settingsScreen = undefined;
                if (torn) return;
                if (rowsChanged === true || hiddenChanged) homeRealtime?.clearPendingRefresh();
                if (titleArt !== undefined) presentation.acceptTitleArt(titleArt);
                // HomeSectionsEditorModel.refreshScope: Home and library pages read their rows again.
                if (rowsChanged === true) {
                    cache.invalidate();
                    browseStack.publish({ kind: "catalog.changed" });
                }
                container.hidden = false;
                shell.setShowAudiobooks(showAudiobooks?.value === true);
                presentation.reload();
                resolutionCap.reload();
                void navigation.reload();
                if (hiddenChanged) {
                    cache.invalidate();
                    visitedDetails.clear();
                    // This read still has the hidden list from before Settings. A later
                    // Calendar visit applies the new one; the old answer must not put
                    // those tabs back. The visit itself waits: Back selects Home.
                    homeLibraries?.abort();
                    const calendar = browseStack.entries().find(entry => entry.kind === "calendar");
                    home.stale = true;
                    browseStack.resetRoots(calendar === undefined ? [["home", home]] : [["home", home], ["calendar", calendar]]);
                    if (calendar !== undefined) { calendar.stale = true; calendarLibrariesStale = true; }
                }
                // TVSettingsView.exitSettingsToHome calls switchTab(.home). selectRoot
                // then replaces whichever tab opened Settings, so the rail's Back
                // lands on Home.
                browseStack.resetToHome({ zone: "nav", key: "home" }, () => {
                    // Home is the top route from here, so the marquee's repaint reads Home's enrichment, not the page that opened Settings.
                    reconcileLanguage(false);
                    host.listen();
                });
                syncHomeRealtime();
                notifyHomeOverlayClosed();
                // Settings writes most of what a Play reads at startup without the player's flusher, so a cached read cannot outlive it.
                startupSettings.clear();
                const spoilersAfterSettings = episodeSpoilers?.settings;
                if (spoilersBeforeSettings?.hidesImages !== spoilersAfterSettings?.hidesImages || spoilersBeforeSettings?.hidesOverviews !== spoilersAfterSettings?.hidesOverviews) shell.repaint();
                probeWatchParty();
            }, server.profileLaunch, {
                ...(showAudiobooks === undefined ? {} : { showAudiobooks }),
                stillWatching,
                playerSettings,
                profileName,
                profileAvatarUrl,
                profileAvatarText,
                accountName: session.account?.username,
                switchProfile: chooseProfile,
                serverName: cachedBranding(options.publicStorage, context.baseUrl)?.serverName,
                removesServer: () => signOutRemovesServer(() => server.accounts.directory.list(), context.baseUrl),
                homeRows: {
                    libraries: () => ((home.kind === "home" ? home.data?.libraries : undefined) ?? visibleLibraries(cache.peek(operations.listUserLibraries()) ?? [], cache.peek(operations.hiddenLibraries()) ?? []))
                        .filter(library => allowAudiobooks || library.type !== "audiobooks"),
                    sections: scope => scope.kind === "home"
                        ? (home.kind === "home" ? home.data?.sections : undefined) ?? cache.peek(operations.listHomeSections()) ?? []
                        : browseStack.entries().flatMap(entry => entry.kind === "library" && entry.library.id === scope.libraryId ? entry.discovery?.data?.sections ?? [] : []),
                },
                ...(options.onSignOut === undefined ? {} : { signOut: options.onSignOut }),
                ...(options.onSwitchServer === undefined ? {} : { switchServer: options.onSwitchServer }),
            }, options.onAccounts, episodeSpoilers, experimental, themePrefs, languagePrefs, diagnostics, options.sendDiagnostics);
            syncThemeMusic();
        },
        personal: (source, anchor = "profiles") => {
            if (source !== "history") clearPersonalRoot();
            const origin = top();
            const selected = source === "history" ? anchor : origin === undefined ? "home" : tabFocus(origin).key;
            push(newRoute({ kind: "personal", source, anchor: selected, filter: "movie", pages: newPages(), pendingIndex: undefined }));
            if (origin !== undefined) origin.focus = { zone: "nav", key: selected };
        },
        switchProfile: chooseProfile,
        ...(options.onAddProfile === undefined ? {} : { addProfile: () => {
            const current = top();
            // Apple TV's live Browse return lands on its first control, despite the shell's avatar claim.
            const focus = current?.kind === "library" && current.discovery?.mode === "Browse"
                ? { zone: "controls", key: "sort" }
                : { zone: "nav", key: "profiles" };
            coverBrowse(back => options.onAddProfile?.(back), focus);
        } }),
        profileCount: () => {
            try { return server.accounts.directory.list().find(row => row.id === server.accounts.localAccountId)?.profileCount ?? 0; }
            catch { return 0; } // An unreadable account list is a list not read yet: Switch Profile.
        },
        profileLimit: () => {
            try { return server.accounts.directory.list().find(row => row.id === server.accounts.localAccountId)?.maxProfiles; }
            catch { return undefined; }
        },
        ...(options.onSwitchServer === undefined ? {} : { switchServer: () => coverBrowse(back => options.onSwitchServer?.(back)) }),
        ...(options.onSignOut === undefined ? {} : { signOut: options.onSignOut }),
        ...(session.account ? { accountName: session.account.username } : {}),
        lastAccount: signOutRemovesServer(() => server.accounts.directory.list(), context.baseUrl),
    }, focus => refreshChrome(focus), options.publicStorage, `silo.skyline.scope:${JSON.stringify([server.server.serverId, session.activeProfile.id])}`, context.baseUrl);
    languagePrefs.subscribe(() => {
        if (!torn && !playing && settingsScreen === undefined) reconcileLanguage(true);
    });
    shell.translations = translations;
    translations.subscribeMode(() => { if (!torn) shell.armTranslation(); });
    translations.cards.subscribe(() => { if (!torn) shell.refreshTranslation(); });
    void translations.ensure();
    resolutionCap.ensure();
    shell.titleArt = () => presentation.showsTitleArt;
    episodeSpoilers = new EpisodeSpoilerPreferences(session, options.publicStorage);
    shell.spoilers = () => episodeSpoilers?.settings ?? { hidesImages: false, hidesOverviews: false };
    let shownSpoilers = episodeSpoilers.settings;
    episodeSpoilers.subscribe(() => {
        const next = episodeSpoilers?.settings;
        if (next === undefined || (next.hidesImages === shownSpoilers.hidesImages && next.hidesOverviews === shownSpoilers.hidesOverviews)) return;
        shownSpoilers = next;
        if (torn || playing || settingsScreen !== undefined) return;
        render(host.focused());
        shell.repaint();
    });
    episodeSpoilers.start();
    const enrichedScene = (): boolean => { const current = top(); return current?.kind === "home" || current?.kind === "for_you" || (current?.kind === "library" && current.discovery?.mode === "Recommended"); };
    shell.details = (card, continuing) => !enrichedScene() ? { line: undefined, badges: undefined } : { line: homeDetails.detailLine(card.id), badges: continuing ? homeDetails.savedFile(card)?.badges : undefined };
    shell.filled = card => enrichedScene() ? homeDetails.filled(card) : card;
    // This profile's last bar, or no library tabs when it has none. An empty
    // update here would drop Movies and Series that a later failed read should keep.
    shell.setShowAudiobooks(showAudiobooks?.value === true);
    shell.update(pendingHomeLibraries ?? []);
    void navigation.reload();
    void notifications.probe();
    void requests.probe();
    probeWatchParty();
    options.diagnostics?.navigation.attach(navigationSource);
    host.listen();
    browseStack.start(undefined);

    return {
        resumeAfterPlayback() {
            watchPartyPlayerMounted = false;
            if (torn || !playing) {
                return;
            }
            playing = false;
            cache.invalidate();
            container.hidden = false;
            browseStack.publish({ kind: "playback.resumed" });
            host.listen();
            reconcileLanguage(false);
            const current = top();
            if (current !== undefined) {
                showRoute(current, current.focus);
            }
            if (options.onWatchPartyContext !== undefined) queueMicrotask(flushPendingWatchPartyContext);
        },
        refreshAfterBackgroundPlayback() {
            if (torn) return;
            cache.invalidate();
            browseStack.publish({ kind: "catalog.changed" });
            if (playing || settingsScreen !== undefined || cardActions.active || requestMenu.active) return;
            const current = top();
            if (current !== undefined) {
                showRoute(current, host.focused());
            }
        },
        setAudiobookActive(active) {
            if (torn) return;
            audiobookActive = active;
            syncThemeMusic();
        },
        setAudiobookNowPlaying(state) {
            if (torn) return;
            const focused = host.focused();
            if (shell.setNowPlaying(state) && !playing && settingsScreen === undefined && lastRoot !== undefined && top() === lastRoot.route) {
                refreshChrome(state === undefined && focused?.zone === "nav" && focused.key === "audiobook-now-playing" ? { zone: "nav", key: "profiles" } : focused);
            }
        },
        enterAudiobookOverlay(onOpen) {
            hideForOverlay(onOpen);
        },
        updateProfile(profile) {
            if (torn) return;
            profileName = profile.name;
            profileAvatarUrl = avatarReference(profile);
            profileAvatarText = avatarText(profile);
            shell.setAvatar(profileName, profileAvatarUrl, context.baseUrl, profileAvatarText);
        },
        open,
        destroy: teardown,
        spoilers: () => episodeSpoilers?.settings ?? { hidesImages: false, hidesOverviews: false },
        resolutionCap: () => resolutionCap,
        playerSettings: () => playerSettings,
        startupSettings: () => startupSettings,
        stillWatchingThreshold: () => stillWatching.value,
        watchPartyHub: () => watchPartyHub,
        enterWatchPartyPlayback() {
            if (torn) return;
            watchPartyPlayerMounted = true;
            pendingWatchPartyContext = undefined;
            if (settingsScreen !== undefined) {
                settingsScreen.destroy();
                settingsScreen = undefined;
            }
            if (!playing) {
                const current = top();
                if (current !== undefined) current.focus = host.focused();
                stopDetails();
                playing = true;
                syncHomeRealtime();
                syncThemeMusic();
                cancelCalendarDay();
                host.holdVisit();
                shell.hide();
                host.stop();
                container.hidden = true;
            }
            if (cardActions.active) cardActions.close();
            if (requestMenu.active) requestMenu.close();
        },
        notifyOverlayClosed() {
            notifyHomeOverlayClosed();
        },
    };
}

function refusedCatalogPath(path: string): boolean {
    const bare = path.split("?")[0] ?? "";
    return /^\/catalog\/items\/[^/]+$/.test(bare) || /^\/catalog\/series\/[^/]+\/seasons$/.test(bare);
}

function rememberedImages(raw: string | null | undefined): ImageCapabilities | undefined {
    if (raw === null || raw === undefined) return undefined;
    try { return decodeImageCapabilities(JSON.parse(raw)); } catch { return undefined; }
}
