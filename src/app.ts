import type { AudiobookPlayRequest } from "./player/audiobookController.ts";
import { AudiobookHost } from "./player/audiobookHost.ts";
import { startPlayback, type PlayerPlatform, type PlayerScreen } from "./player/playerScreen.ts";
import { samePlaybackContext, type WatchPartyPlaybackContext } from "./player/watchPartySync.ts";
import { DiagnosticsCollector, type DiagnosticsDeviceInfo, type DiagnosticsIncidentRecord, diagnosticsFingerprint, sendDiagnosticsReportFor } from "./diagnostics.ts";
import { connect, type ConnectedServer, type SessionCoreDeps } from "./session/core.ts";
import type { LogoutResult } from "./session/session.ts";
import { mountBrowse, type Browse, type PlayRequest } from "./ui/browse.ts";
import { useArtworkFetch } from "./ui/artworkFetch.ts";
import type { WatchPartyHub } from "./ui/watchPartyHub.ts";
import { mountExitDialog, type ExitDialog } from "./ui/exitDialog.ts";
import { remoteKey } from "./ui/keys.ts";
import { avatarReference, avatarText } from "./ui/profilePicker.ts";
import { mountProfiles, type ProfileHandoff, type ProfileScreens } from "./ui/profiles.ts";
import { actions, button, el, ScreenHost, startupSplash, syncStartupSplash } from "./ui/screen.ts";
import { mountSignIn, rememberServer, type SignInScreens } from "./ui/signIn.ts";
import { mountAccounts, type AccountsScreen } from "./ui/accounts.ts";
import { cachedBranding } from "./ui/brandingCache.ts";
import { AccountDirectory, AccountVault, type SavedAccount } from "./session/accounts.ts";
import { openSecretStore } from "./session/secretStore.ts";
import { onCatalogLoaded, translate } from "./i18n/translate.ts";
import { lateRedraw } from "./ui/selectRelease.ts";

export interface AppOptions {
    readonly core: SessionCoreDeps;
    readonly diagnostics?: DiagnosticsDeviceInfo;
    readonly player: PlayerPlatform | undefined;
    readonly exit: () => void;
    /** Browse's `allowAudiobooks`. The Samsung TV app leaves it unset; only tests of the hidden audiobook code set it. */
    readonly allowAudiobooks?: boolean;
}

export interface SiloApp { destroy(): void; }

interface ProfileRoute {
    readonly pickerRequested?: boolean;
    readonly skipRemembered?: boolean;
    readonly returnToAccounts?: boolean;
    readonly sessionExpired?: boolean;
    /** The sign-in was opened from Change Account, so Back returns there. */
    readonly fromAccounts?: boolean;
    /** Change Account's Add account: a new account, not a saved one to renew (TVLoginView.signInHeadline). */
    readonly addingAccount?: boolean;
}

export function mountApp(root: HTMLElement, options: AppOptions): SiloApp {
    let signIn: SignInScreens | undefined;
    let profiles: ProfileScreens | undefined;
    let browse: Browse | undefined;
    let player: PlayerScreen | undefined;
    let activeWatchPartyContext: WatchPartyPlaybackContext | undefined;
    let audiobookHost: AudiobookHost | undefined;
    let profile: ProfileHandoff | undefined;
    let exitDialog: ExitDialog | undefined;
    let reconcileStartup: (() => void) | undefined;
    let destroyed = false;
    let activeServer: ConnectedServer | undefined;
    let accounts: AccountsScreen | undefined;
    let addProfileOpen = false;
    let deferredWatchParty: {
        readonly server: ConnectedServer;
        readonly active: ProfileHandoff;
        readonly content: Browse;
        readonly context: WatchPartyPlaybackContext;
        readonly hub: WatchPartyHub;
    } | undefined;
    let deferredResumeAfterPlayback = false;
    let connected: ConnectedServer | undefined;
    let startup: ScreenHost | undefined;
    let startupSplashNode: HTMLElement | undefined;
    let stopStartupSplashCatalog: (() => void) | undefined;
    const clearStartupSplash = (): void => {
        stopStartupSplashCatalog?.();
        stopStartupSplashCatalog = undefined;
        startupSplashNode?.remove();
        startupSplashNode = undefined;
        for (const node of root.querySelectorAll(":scope > .auger-startup-splash")) node.remove();
    };
    const showStartupSplash = (): void => {
        clearStartupSplash();
        startupSplashNode = startupSplash();
        root.appendChild(startupSplashNode);
        startupSplashNode.focus({ preventScroll: true });
        stopStartupSplashCatalog = onCatalogLoaded(() => {
            if (startupSplashNode !== undefined) syncStartupSplash(startupSplashNode);
        });
    };
    const diagnostics = new DiagnosticsCollector(
        options.diagnostics ?? { appVersion: options.player?.appVersion ?? APP_VERSION, tvModel: options.core.deviceName ?? "Samsung TV" },
        options.core.clock,
        options.core.publicStorage,
    );
    const autoReportController = new AbortController();
    let autoReportInFlight = false;
    const triggerAutoReport = (incident?: DiagnosticsIncidentRecord): void => {
        if (destroyed || autoReportInFlight) return;
        const report = incident ?? { snapshot: diagnostics.snapshot() };
        const fp = incident === undefined ? diagnosticsFingerprint(report.snapshot, undefined, "app") : diagnostics.claimAutoReport(incident);
        if (fp === undefined || (incident === undefined && !diagnostics.canAutoReport(fp))) return;
        autoReportInFlight = true;
        diagnostics.markAutoAttempt();
        void sendDiagnosticsReportFor(report, activeCore.fetch, { signal: autoReportController.signal, auto: true })
            .then(result => {
                if (result.ok) diagnostics.markAutoDelivered(fp);
            }, () => undefined)
            .finally(() => { autoReportInFlight = false; });
    };
    const classifyError = (value: unknown, fallback: string): string => {
        if (value instanceof Error && /^[A-Za-z][A-Za-z0-9_]{0,31}$/.test(value.name)) return value.name;
        return fallback;
    };
    const onWindowError = (event: ErrorEvent): void => {
        if (destroyed) return;
        // Record only a safe error class identifier; never forward free-form messages that could contain account names or media titles.
        diagnostics.recordAppError(classifyError(event.error, "UncaughtError"));
        triggerAutoReport();
    };
    const onUnhandledRejection = (event: PromiseRejectionEvent): void => {
        if (destroyed) return;
        diagnostics.recordAppError(classifyError(event.reason, "UnhandledRejection"));
        triggerAutoReport();
    };
    const transient = new Map<string, string>();
    useArtworkFetch(options.core.fetch);
    let activeCore: SessionCoreDeps = { ...options.core, clientVersion: options.core.clientVersion ?? options.player?.appVersion ?? APP_VERSION, fetch: diagnostics.navigation.timedFetch(options.core.fetch), transientAccounts: {
        secrets: openSecretStore(undefined),
        storage: { getItem: key => transient.get(key) ?? null, setItem: (key, value) => { transient.set(key, value); }, removeItem: key => { transient.delete(key); } },
    } };
    const liveAccounts = new Map<string, ConnectedServer>();
    const liveKey = (baseUrl: string, accountId: string): string => JSON.stringify([baseUrl, accountId]);
    activeCore = { ...activeCore, reuseAccount: (baseUrl, accountId) => liveAccounts.get(liveKey(baseUrl, accountId)), beforeAccountSignOut: async (baseUrl, accountId) => {
        const key = liveKey(baseUrl, accountId);
        await liveAccounts.get(key)?.session.retire();
        liveAccounts.delete(key);
    } };

    let videoStartGen = 0;
    let cancelPendingVideoBack: (() => void) | undefined;
    const cancelPendingVideoStart = (): void => {
        videoStartGen++;
        cancelPendingVideoBack?.();
        cancelPendingVideoBack = undefined;
    };

    const closeExit = (): void => {
        exitDialog?.destroy();
        exitDialog = undefined;
    };

    const stopContent = (): void => {
        cancelPendingVideoStart();
        activeWatchPartyContext = undefined;
        deferredWatchParty = undefined;
        deferredResumeAfterPlayback = false;
        addProfileOpen = false;
        accounts?.destroy(); accounts = undefined;
        profile?.signal.removeEventListener("abort", stopContent);
        profile = undefined;
        closeExit();
        player?.destroy();
        player = undefined;
        audiobookHost?.destroy();
        audiobookHost = undefined;
        browse?.destroy();
        browse = undefined;
    };

    const showSignIn = (notice?: LogoutResult, chooseServer = false, account?: SavedAccount, address?: string, pickerRequested = false, route?: ProfileRoute): void => {
        clearStartupSplash();
        stopContent();
        if (connected?.session.activeProfile) connected.session.setProfile(undefined, "profile_cleared");
        profiles?.destroy();
        profiles = undefined;
        const live = account ? liveAccounts.get(liveKey(account.baseUrl, account.accountId)) : undefined;
        if (live?.session.signedIn && account) {
            try { live.accounts.directory.select(account.id); }
            catch {
                startup = new ScreenHost(root);
                const controls = [button("retry", translate("common.retry"), () => { startup?.destroy(); startup = undefined; showSignIn(notice, chooseServer, account, address, pickerRequested, route); }), button("accounts", translate("signIn.backToProfiles"), () => { startup?.destroy(); startup = undefined; showProfiles(live, { pickerRequested: true }); })];
                startup.show({ name: "account-selection-error", content: [el("h1", "signin-title", "Could not save the account selection"), actions(controls)], controls, focus: "retry", back: undefined });
                return;
            }
            showProfiles(live, { pickerRequested, skipRemembered: route?.skipRemembered === true }); return;
        }
        signIn = mountSignIn(root, {
            core: { ...activeCore, ...(account ? { localAccountId: account.id } : {}), ...(address || account?.needsSignIn ? { addAccount: true } : {}),
                beforeAccountSignIn: async (baseUrl, accountId) => { await liveAccounts.get(liveKey(baseUrl, accountId))?.session.retire(); },
            },
            ...(address || account ? { address: address ?? account!.baseUrl } : {}),
            ...(account ? { username: account.username } : {}),
            onChangeAccount: () => showAccounts(),
            ...(route?.returnToAccounts ? { returnToAccounts: true } : {}),
            ...(route?.addingAccount ? { addingAccount: true } : {}),
            ...(route?.sessionExpired ? { sessionExpired: true } : {}),
            ...(pickerRequested || route?.fromAccounts || route?.returnToAccounts ? { onCancel: () => showAccounts() } : {}),
            ...(chooseServer ? { chooseServer: true } : {}),
            onSignedIn: server => showProfiles(server, { pickerRequested, skipRemembered: route?.skipRemembered === true }),
            ...(notice === undefined ? {} : { signedOut: notice }),
        });
    };

    function showProfiles(server: ConnectedServer, route: ProfileRoute = {}): void {
        clearStartupSplash();
        connected = server;
        if (server.session.account) liveAccounts.set(liveKey(server.server.http.base.baseUrl, server.session.account.id), server);
        signIn = undefined;
        profiles = mountProfiles(root, {
            pickerRequested: route.pickerRequested === true, skipRemembered: route.skipRemembered === true,
            onSessionExpired: () => routeWithoutSignedInAccount(server),
            server, launch: server.profileLaunch,
            onChangeServer: () => showAccounts(),
            onSelected: active => showBrowse(server, active),
            onProfileUpdated: summary => {
                if (profile === undefined || profile.profile.id !== summary.id) return;
                profile = { ...profile, profile: summary };
                browse?.updateProfile(summary);
            },
            onSignedOut: result => {
                profiles = undefined;
                const account = result?.server === "not_signed_in" ? server.accounts.directory.list().find(row => row.id === server.accounts.localAccountId) : undefined;
                showSignIn(account ? undefined : result, false, account);
            },
            serverName: () => cachedBranding(activeCore.publicStorage, server.server.http.base.baseUrl)?.serverName,
        });
    }

    // A row can say "sign in again" while its session still works, when the key store refused to save it.
    const hasLiveSession = (row: SavedAccount): boolean => liveAccounts.get(liveKey(row.baseUrl, row.accountId))?.session.signedIn === true;

    // ChangeAccountModel.choose: a saved account that is not open yet opens while Change Account stays up and
    // spins on its card. One that cannot restore quietly (offline, expired, unreadable) goes to the sign-in screen.
    const openFromAccounts = (account: SavedAccount | undefined, address?: string, inPlace?: boolean): Promise<void> | void => {
        const open = account !== undefined && connected?.session.signedIn === true && connected.accounts.localAccountId === account.id;
        if (account !== undefined && inPlace === true && !account.needsSignIn && !open && !hasLiveSession(account)) return restoreFromAccounts(account);
        openWithSignIn(account, address);
    };

    const restoreFromAccounts = async (account: SavedAccount): Promise<void> => {
        const screen = accounts;
        const result = await connect(account.baseUrl, { ...activeCore, localAccountId: account.id }).catch(() => undefined);
        if (accounts !== screen) return;
        if (result?.status === "connected" && result.restore === "signed_in") {
            rememberServer(activeCore, result.server.http.base.baseUrl);
            stopContent();
            // The same cleanup showSignIn does: a Browse session opened this screen with its profile still active.
            if (connected?.session.activeProfile) connected.session.setProfile(undefined, "profile_cleared");
            profiles?.destroy();
            profiles = undefined;
            showProfiles(result, { skipRemembered: true });
            return;
        }
        openWithSignIn(account);
    };

    const openWithSignIn = (account: SavedAccount | undefined, address?: string): void => {
        accounts?.destroy();
        accounts = undefined;
        if (account?.needsSignIn && !hasLiveSession(account)) {
            // ChangeAccountModel.choose: signing in again ends at the picker, as for any chosen account.
            showSignIn(undefined, false, account, address, false, { returnToAccounts: true, skipRemembered: true });
            return;
        }
        // The open account is Switch Profile (picker). Another account skips a remembered
        // profile, except its only PIN-less profile, which opens (AppRouter.openAccount).
        const current = account !== undefined && connected?.session.signedIn === true && connected.accounts.localAccountId === account.id;
        const adding = account === undefined;
        showSignIn(undefined, adding && address === undefined, account, address, current, {
            fromAccounts: true,
            ...(adding ? { addingAccount: true } : {}),
            returnToAccounts: adding || account?.needsSignIn === true,
            skipRemembered: account !== undefined && !current,
        });
    };

    const routeWithoutSignedInAccount = (server: ConnectedServer): void => {
        // The vault may keep its accounts in memory only, so read the one it writes.
        const directory = server.accounts.directory;
        const expiredId = server.accounts.localAccountId;
        // The vault records this after the listener runs. The route has to see it now.
        try { if (expiredId !== undefined) directory.update(expiredId, { needsSignIn: true }); } catch { /* clear() writes the same flag. */ }
        let rows: readonly SavedAccount[] = [];
        try { rows = directory.list(); } catch { rows = []; }
        // AppRouter.signedOutDestination: another account that can open a profile opens Change Account.
        // The expired one never counts, even when its flag could not be saved.
        if (rows.some(row => row.id !== expiredId && (!row.needsSignIn || hasLiveSession(row)))) { showAccounts(); return; }
        const renewing = rows.find(row => row.id === expiredId) ?? rows.find(row => row.baseUrl === server.server.http.base.baseUrl && row.needsSignIn);
        showSignIn(undefined, false, renewing, undefined, false, { sessionExpired: true });
    };

    const switchServer = (server: ConnectedServer, back: () => void): void => {
        accounts?.destroy();
        let closed = false;
        accounts = mountAccounts(root, activeCore, server, openFromAccounts, () => {
            if (closed) return;
            closed = true;
            accounts = undefined;
            back();
            browse?.notifyOverlayClosed();
            flushDeferredWatchParty();
        });
    };

    const showAccounts = (manage = false): void => {
        clearStartupSplash();
        stopContent();
        profiles?.destroy(); profiles = undefined;
        if (connected?.session.activeProfile) connected.session.setProfile(undefined, "profile_cleared");
        signIn?.destroy(); signIn = undefined;
        accounts?.destroy();
        accounts = mountAccounts(root, activeCore, connected, openFromAccounts, () => {
            accounts = undefined;
            if (connected?.session.signedIn) showProfiles(connected, { pickerRequested: true });
            else showSignIn(undefined, true);
        }, manage);
    };

    const showBrowse = (server: ConnectedServer, active: ProfileHandoff): void => {
        clearStartupSplash();
        if (activeServer !== undefined && activeServer !== server) diagnostics.clear();
        diagnostics.setServerVersion(server.server.serverVersion);
        activeServer = server;
        server.profileLaunch.recordActive();
        stopContent();
        if (destroyed || active.signal.aborted) {
            return;
        }
        profile = active;
        // The signal aborts before profile-screen listeners reclaim the root.
        active.signal.addEventListener("abort", stopContent, { once: true });
        // Another profile, a refused PIN or an ended sign-in ends this profile session's evidence; it is never sent later.
        active.signal.addEventListener("abort", () => diagnostics.clear(), { once: true });
        const avatar = avatarReference(active.profile);
        const text = avatarText(active.profile);
        const content = mountBrowse(root, {
            server,
            diagnostics,
            ...(options.allowAudiobooks === true ? { allowAudiobooks: true } : {}),
            sendDiagnostics: (collector, signal, category) => sendDiagnosticsReportFor(collector.reportFor(category), activeCore.fetch, { signal }),
            profileName: active.profile.name,
            ...(avatar === undefined ? {} : { profileAvatarUrl: avatar }),
            ...(text === undefined ? {} : { profileAvatarText: text }),
            ...(activeCore.publicStorage === undefined ? {} : { publicStorage: activeCore.publicStorage }),
            ...(activeCore.keyManager === undefined ? {} : { keyManager: activeCore.keyManager }),
            onSignOut: () => {
                diagnostics.clear();
                stopContent();
                profiles?.signOut();
            },
            onSwitchServer: back => switchServer(server, back),
            onAccounts: back => {
                accounts?.destroy();
                let closed = false;
                accounts = mountAccounts(root, activeCore, server, openFromAccounts, () => {
                    if (closed) return;
                    closed = true;
                    accounts = undefined;
                    if (active.signal.aborted) {
                        showAccounts();
                        return;
                    }
                    back();
                    flushDeferredWatchParty();
                }, true,
                () => { diagnostics.clear(); active.signal.removeEventListener("abort", stopContent); profiles?.destroy(); profiles = undefined; });
            },
            onChooseProfile: () => {
                stopContent();
                profiles?.switchProfile();
            },
            onAddProfile: back => {
                if (profiles === undefined) {
                    back();
                    return;
                }
                addProfileOpen = true;
                let closed = false;
                const done = (): void => {
                    if (closed) return;
                    closed = true;
                    addProfileOpen = false;
                    back();
                    flushDeferredWatchParty();
                };
                profiles.addProfile(done);
            },
            onPlay: (request) => { void play(server, active, content, request); },
            onPlayAudiobook: (request) => playAudiobook(active, content, request),
            onWatchPartyContext: (context, hub) => { handleWatchPartyContext(server, active, content, context, hub); },
            isExternalOverlayOpen: appOverlayActive,
            ...(options.core.clock === undefined ? {} : { clock: options.core.clock }),
        });
        const host = options.player === undefined
            ? undefined
            : new AudiobookHost(root, {
                server,
                platform: options.player,
                onMinimize: () => {
                    if (!destroyed && !active.signal.aborted && browse === content && player === undefined) content.resumeAfterPlayback();
                },
                onExit: () => {
                    if (!destroyed && !active.signal.aborted && browse === content && player === undefined) content.resumeAfterPlayback();
                },
                onFinished: () => {
                    if (!destroyed && !active.signal.aborted && browse === content && player === undefined) content.resumeAfterPlayback();
                },
                onBackgroundEnd: () => {
                    if (!destroyed && !active.signal.aborted && browse === content && player === undefined) content.refreshAfterBackgroundPlayback();
                },
            });
        audiobookHost = host;
        if (host !== undefined) {
            host.subscribe((_view, visible) => {
                if (destroyed || active.signal.aborted || browse !== content) return;
                const np = host.nowPlaying;
                content.setAudiobookActive(np !== undefined);
                content.setAudiobookNowPlaying(
                    !visible && np !== undefined
                        ? { title: np.title, paused: np.paused, onOpen: () => content.enterAudiobookOverlay(() => host.show()) }
                        : undefined,
                );
            });
        }
        browse = content;
    };

    const playAudiobook = (active: ProfileHandoff, content: Browse, request: AudiobookPlayRequest): void => {
        cancelPendingVideoStart();
        const resume = (): void => {
            player = undefined;
            if (!destroyed && !active.signal.aborted && browse === content) {
                content.resumeAfterPlayback();
            }
        };
        if (options.player === undefined || audiobookHost === undefined) {
            player = unavailablePlayer(root, resume);
            return;
        }
        if (audiobookHost.nowPlaying?.contentId === request.contentId && !request.restart) {
            if (request.startSeconds === undefined) audiobookHost.show();
            else audiobookHost.seekAndShow(request.startSeconds);
            return;
        }
        audiobookHost.start(request);
    };

    const appOverlayActive = (): boolean =>
        accounts !== undefined || addProfileOpen || exitDialog !== undefined;

    const flushDeferredWatchParty = (): void => {
        if (destroyed || appOverlayActive()) return;
        const pending = deferredWatchParty;
        deferredWatchParty = undefined;
        if (pending !== undefined) {
            deferredResumeAfterPlayback = false;
            handleWatchPartyContext(pending.server, pending.active, pending.content, pending.context, pending.hub);
            return;
        }
        if (deferredResumeAfterPlayback) {
            deferredResumeAfterPlayback = false;
            if (activeWatchPartyContext === undefined && player === undefined) {
                browse?.resumeAfterPlayback();
            }
        }
    };

    const handleWatchPartyContext = (server: ConnectedServer, active: ProfileHandoff, content: Browse, context: WatchPartyPlaybackContext | undefined, hub: WatchPartyHub): void => {
        if (destroyed || active.signal.aborted || browse !== content) return;
        if (appOverlayActive()) {
            if (context === undefined) {
                deferredWatchParty = undefined;
                if (activeWatchPartyContext !== undefined) {
                    cancelPendingVideoStart();
                    activeWatchPartyContext = undefined;
                    player?.destroy();
                    player = undefined;
                    deferredResumeAfterPlayback = true;
                }
            } else if (samePlaybackContext(activeWatchPartyContext, context)) {
                deferredWatchParty = undefined;
            } else {
                deferredWatchParty = { server, active, content, context, hub };
            }
            return;
        }
        deferredWatchParty = undefined;
        deferredResumeAfterPlayback = false;
        if (context === undefined) {
            if (activeWatchPartyContext === undefined) return;
            cancelPendingVideoStart();
            activeWatchPartyContext = undefined;
            player?.destroy();
            player = undefined;
            content.resumeAfterPlayback();
            return;
        }
        if (samePlaybackContext(activeWatchPartyContext, context)) return;
        cancelPendingVideoStart();
        activeWatchPartyContext = context;
        player?.destroy();
        player = undefined;
        content.enterWatchPartyPlayback();
        void play(server, active, content, hub.playbackRequestFor(context));
    };

    const play = async (server: ConnectedServer, active: ProfileHandoff, content: Browse, request: PlayRequest): Promise<void> => {
        cancelPendingVideoStart();
        const gen = videoStartGen;
        const isWatchParty = request.watchPartyContext !== undefined;
        activeWatchPartyContext = request.watchPartyContext;
        if (!isWatchParty) {
            deferredWatchParty = undefined;
        }
        deferredResumeAfterPlayback = false;
        const resume = (): void => {
            activeWatchPartyContext = undefined;
            player = undefined;
            if (!destroyed && !active.signal.aborted && browse === content) {
                if (appOverlayActive()) {
                    deferredResumeAfterPlayback = true;
                } else {
                    deferredResumeAfterPlayback = false;
                    content.resumeAfterPlayback();
                }
            }
        };
        if (audiobookHost?.isActive) {
            const isPending = (): boolean =>
                !destroyed && !active.signal.aborted && browse === content && gen === videoStartGen;
            const releaseBack = (): void => {
                window.removeEventListener("keydown", onPendingBack, true);
                active.signal.removeEventListener("abort", releaseBack);
                if (cancelPendingVideoBack === releaseBack) cancelPendingVideoBack = undefined;
            };
            const onPendingBack = (event: KeyboardEvent): void => {
                if (!isPending() || event.defaultPrevented || exitDialog !== undefined || remoteKey(event) !== "back") return;
                event.preventDefault();
                event.stopImmediatePropagation();
                cancelPendingVideoStart();
                resume();
            };
            cancelPendingVideoBack = releaseBack;
            window.addEventListener("keydown", onPendingBack, true);
            active.signal.addEventListener("abort", releaseBack, { once: true });
            try {
                await audiobookHost.stop();
            } catch {
                // Best-effort audiobook teardown must not block video playback.
            } finally {
                releaseBack();
            }
            if (!isPending()) return;
        }
        const hub = isWatchParty ? content.watchPartyHub() : undefined;
        if (isWatchParty && appOverlayActive()) {
            activeWatchPartyContext = undefined;
            deferredResumeAfterPlayback = true;
            if (request.watchPartyContext !== undefined && hub !== undefined) {
                deferredWatchParty = { server, active, content, context: request.watchPartyContext, hub };
            }
            return;
        }
        player = options.player === undefined
            ? unavailablePlayer(root, resume)
            : startPlayback(root, server, request, { onBack: resume, onEnd: resume, onError: resume }, options.player, () => content.spoilers(), activeCore.publicStorage, content.resolutionCap(), diagnostics, record => triggerAutoReport(record), content.playerSettings(), () => content.stillWatchingThreshold(), hub === undefined ? undefined : { hub }, content.startupSettings());
    };

    const onBack = (event: KeyboardEvent): void => {
        if (destroyed || event.defaultPrevented || remoteKey(event) !== "back" || exitDialog !== undefined) {
            return;
        }
        event.preventDefault();
        exitDialog = mountExitDialog(root, () => {
            activeServer?.profileLaunch.recordAway();
            player?.destroy();
            player = undefined;
            audiobookHost?.destroy();
            audiobookHost = undefined;
            options.exit();
            destroy();
        }, () => { exitDialog = undefined; browse?.notifyOverlayClosed(); flushDeferredWatchParty(); window.setTimeout(() => reconcileStartup?.(), 0); });
    };

    const onAudiobookMediaKey = (event: KeyboardEvent): void => {
        if (destroyed || exitDialog !== undefined || player !== undefined) return;
        if (audiobookHost === undefined || audiobookHost.nowPlaying === undefined || audiobookHost.isVisible) return;
        if (audiobookHost.handleMediaKey(event)) {
            event.preventDefault();
            event.stopImmediatePropagation();
        }
    };

    const onVisibility = (): void => {
        if (activeServer === undefined || activeServer.session.activeProfile === undefined) return;
        if (document.hidden) { activeServer.profileLaunch.recordAway(); return; }
        const expired = activeServer.profileLaunch.requiresSelection();
        if (expired) {
            activeServer.profileLaunch.requireSelection();
            stopContent();
            activeServer.session.setProfile(undefined, "profile_cleared");
            profiles?.switchProfile();
        } else activeServer.profileLaunch.recordActive();
    };
    const onPageHide = (): void => { activeServer?.profileLaunch.recordAway(); destroy(); };
    const destroy = (): void => {
        if (destroyed) {
            return;
        }
        destroyed = true;
        clearStartupSplash();
        autoReportController.abort();
        window.removeEventListener("error", onWindowError);
        window.removeEventListener("unhandledrejection", onUnhandledRejection);
        window.removeEventListener("keydown", onBack);
        window.removeEventListener("keydown", onAudiobookMediaKey, true);
        window.removeEventListener("pagehide", onPageHide);
        document.removeEventListener("visibilitychange", onVisibility);
        stopContent();
        profiles?.destroy();
        profiles = undefined;
        signIn?.destroy();
        signIn = undefined;
        accounts?.destroy(); accounts = undefined;
        startup?.destroy(); startup = undefined;
    };

    window.addEventListener("error", onWindowError);
    window.addEventListener("unhandledrejection", onUnhandledRejection);
    window.addEventListener("keydown", onBack);
    window.addEventListener("keydown", onAudiobookMediaKey, true);
    window.addEventListener("pagehide", onPageHide);
    document.addEventListener("visibilitychange", onVisibility);
    const migrate = async (): Promise<void> => {
        startup?.destroy(); startup = undefined;
        showStartupSplash();
        try {
            const directory = new AccountDirectory(options.core.publicStorage, options.core.randomBytes);
            const selected = directory.list().find(row => row.id === directory.selected);
            const address = selected?.baseUrl ?? options.core.publicStorage?.getItem("silo.native.server");
            if (address) {
                const result = await new AccountVault(openSecretStore(options.core.keyManager), options.core.publicStorage, address, options.core.randomBytes).load();
                if (result.status === "unavailable") throw new Error("Saved accounts unavailable");
            }
            if (destroyed) return;
            const account = directory.list().find(row => row.id === directory.selected);
            if ((!account || account.needsSignIn) && directory.list().some(row => !row.needsSignIn)) showAccounts();
            else showSignIn(undefined, false, account);
        } catch {
            if (destroyed) return;
            clearStartupSplash();
            const host = new ScreenHost(root);
            startup = host;
            const draw = (): void => {
                const controls = [button("retry", translate("common.retry"), () => { void migrate(); }), button("continue", "Continue without saved accounts", () => {
                    startup?.destroy(); startup = undefined;
                    activeCore = { ...activeCore, publicStorage: undefined, keyManager: undefined };
                    showSignIn();
                })];
                host.show({ name: "accounts-storage-error", content: [el("h1", "signin-title", "Saved accounts unavailable"), el("p", "signin-text", "Your saved sign-ins have been kept. Retry, or sign in for this session."), actions(controls)], controls, focus: "retry", back: undefined });
            };
            draw();
            // A cold launch fetches the shown language while this draws, so the button is drawn again when the file lands (the focused control stays).
            let landed = false;
            const late = lateRedraw(() => exitDialog !== undefined, () => {
                landed = false;
                if (startup === host) draw();
                else { stopCatalog(); reconcileStartup = undefined; }
            });
            const stopCatalog = onCatalogLoaded(() => { landed = true; late.arrived(); });
            // Closing the exit dialog is no key release the redraw can wait for, so it asks again, after Cancel has put focus back.
            reconcileStartup = () => { if (landed) late.arrived(); };
        }
    };
    void migrate();
    return { destroy };
}

export function unavailablePlayer(root: HTMLElement, back: () => void): PlayerScreen {
    const container = el("div", "signin");
    root.appendChild(container);
    const host = new ScreenHost(container);
    const destroy = (): void => {
        host.destroy();
        container.remove();
    };
    const close = (): void => { destroy(); back(); };
    const control = button("back", translate("common.back"), close);
    host.show({ name: "playback-unavailable", content: [el("h1", "signin-title", "Playback unavailable"), actions([control])], controls: [control], focus: "back", back: close });
    return { destroy };
}
