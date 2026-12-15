import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Browser, CDPSession } from "playwright";
import { FakeCatalog } from "../native/support/fakeCatalog.ts";
import { FakeSettings } from "../native/support/fakeSettings.ts";
import { PRIMARY_MENU_KEY } from "../../src/contracts/v2/navigation.ts";
import { HIDDEN_KEY } from "../../src/contracts/v2/settings.ts";
import { afterPaint, detailReads, homeDetailsRead, launchBrowser, openTv, pauseTvClock, type Tv } from "./support/tv.ts";

let browser: Browser;
before(async () => { browser = await launchBrowser(); });
after(async () => { await browser.close(); });

interface PerfMetrics {
    readonly layouts: number;
    readonly styleRecalcs: number;
    readonly layoutMs: number;
    readonly scriptMs: number;
}

async function readMetrics(cdp: CDPSession): Promise<PerfMetrics> {
    const { metrics } = await cdp.send("Performance.getMetrics");
    const byName = new Map(metrics.map((metric) => [metric.name, metric.value]));
    return {
        layouts: byName.get("LayoutCount") ?? 0,
        styleRecalcs: byName.get("RecalcStyleCount") ?? 0,
        layoutMs: (byName.get("LayoutDuration") ?? 0) * 1000,
        scriptMs: (byName.get("ScriptDuration") ?? 0) * 1000,
    };
}

function delta(beforeMetrics: PerfMetrics, afterMetrics: PerfMetrics): PerfMetrics {
    return {
        layouts: afterMetrics.layouts - beforeMetrics.layouts,
        styleRecalcs: afterMetrics.styleRecalcs - beforeMetrics.styleRecalcs,
        layoutMs: Math.round((afterMetrics.layoutMs - beforeMetrics.layoutMs) * 10) / 10,
        scriptMs: Math.round((afterMetrics.scriptMs - beforeMetrics.scriptMs) * 10) / 10,
    };
}

function percentile(samples: readonly number[], p: number): number {
    if (samples.length === 0) return 0;
    const sorted = [...samples].sort((a, b) => a - b);
    const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
    return Math.round((sorted[index] ?? 0) * 10) / 10;
}

async function mountHome(tv: Tv, wideRow = false): Promise<void> {
    const catalog = new FakeCatalog();
    if (wideRow) {
        const owner = catalog.households.get("p-owner");
        if (owner !== undefined) {
            const movieIds = [...catalog.titles.keys()].filter(id => id.startsWith("movie:")).slice(0, 16);
            owner.sections = [{ id: "recently_added", title: "Recently Added", items: movieIds }, ...owner.sections];
        }
    }
    tv.fake.catalog = catalog;
    const settings = new FakeSettings(tv.fake);
    settings.profile().set(PRIMARY_MENU_KEY, null);
    settings.profile().set(HIDDEN_KEY, catalog.households.get("p-owner")?.hidden ?? null);
    await tv.page.evaluate(() => window.browseHarness.connect());
    await tv.eventually(async () => tv.fake.devices.size > 0, "device code");
    tv.fake.approve([...tv.fake.devices.keys()][0] ?? "");
    await tv.jump(5000);
    await tv.eventually(() => tv.page.evaluate(() => window.browseHarness.loginPhase === "signed_in"), "signed in");
    await tv.page.evaluate(() => window.browseHarness.selectProfile("p-owner"));
    await tv.page.evaluate(() => window.browseHarness.mount(false));
    await tv.page.locator('.browse[data-view="home"] .browse-card').first().waitFor();
    await homeDetailsRead(tv);
}

test("top-bar tab sweep stays within TV layout/recalc budget without mutating closed panel DOM (#846, #960)", async () => {
    const tv = await openTv(browser, { app: "browse" });
    try {
        await mountHome(tv);
        const cdp = await tv.page.context().newCDPSession(tv.page);
        await cdp.send("Performance.enable");

        await tv.page.locator('[data-focus="home"]').focus();
        await afterPaint(tv);
        await pauseTvClock(tv);

        // Observe mutations on the closed selector/scrim during pure tab sweeps (no panel opened).
        await tv.page.evaluate(() => {
            const state = { selectorMutations: 0, scrimMutations: 0 };
            (window as unknown as { __perfObserverState?: typeof state }).__perfObserverState = state;
            const selector = document.querySelector(".skyline-selector");
            const scrim = document.querySelector(".skyline-dropdown-scrim");
            const obs = new MutationObserver((records) => {
                for (const record of records) {
                    if (record.target === selector) state.selectorMutations++;
                    if (record.target === scrim) state.scrimMutations++;
                }
            });
            if (selector) obs.observe(selector, { attributes: true, childList: true });
            if (scrim) obs.observe(scrim, { attributes: true, childList: true });
            (window as unknown as { __perfObserver?: MutationObserver }).__perfObserver = obs;
        });

        const requestsBefore = tv.fake.requests.length;
        const startMetrics = await readMetrics(cdp);
        const frameTimes: number[] = [];

        // Sweep right across tabs then back left (20 key presses, 16ms apart so no 250ms dwell panel opens).
        const visitedTabs = new Set<string>();
        const sequence = [39, 39, 39, 39, 39, 37, 37, 37, 37, 37, 39, 39, 39, 39, 39, 37, 37, 37, 37, 37];
        for (const keyCode of sequence) {
            const t0 = performance.now();
            await tv.remote(keyCode);
            await tv.jump(16);
            frameTimes.push(performance.now() - t0);
            const current = await tv.focused();
            if (current !== null) visitedTabs.add(current);
        }

        const endMetrics = await readMetrics(cdp);
        const diff = delta(startMetrics, endMetrics);
        const mutations = await tv.page.evaluate(() => {
            const win = window as unknown as { __perfObserver?: MutationObserver; __perfObserverState?: { selectorMutations: number; scrimMutations: number } };
            win.__perfObserver?.disconnect();
            return win.__perfObserverState ?? { selectorMutations: 0, scrimMutations: 0 };
        });

        console.log(
            `[perf-budget] top-bar sweep (20 keys): layouts=${diff.layouts} recalcs=${diff.styleRecalcs} `
            + `layoutMs=${diff.layoutMs} scriptMs=${diff.scriptMs} `
            + `p50=${percentile(frameTimes, 50)}ms p95=${percentile(frameTimes, 95)}ms `
            + `closedPanelMutations=${mutations.selectorMutations + mutations.scrimMutations}`,
        );

        assert.ok(visitedTabs.size >= 4, `expected top-bar sweep to traverse >= 4 distinct tabs, visited ${[...visitedTabs].join(",")}`);
        assert.equal(tv.fake.requests.length, requestsBefore, "top-bar sweep must send zero network requests");
        // Budget gates: moving across tabs while no dropdown is open must not churn the closed selector/scrim DOM or trigger extra layouts.
        assert.equal(mutations.selectorMutations + mutations.scrimMutations, 0, "closed dropdown panel must not mutate on tab focus moves");
        assert.ok(diff.layouts <= 25, `expected <= 25 layouts across 20 top-bar moves, got ${diff.layouts}`);
        assert.ok(diff.styleRecalcs <= 120, `expected <= 120 style recalcs across 20 top-bar moves, got ${diff.styleRecalcs}`);
    } finally {
        await tv.page.context().close();
    }
});

test("top-bar dropdown open/close cycle avoids duplicate blur/layout thrash (#846, #960)", async () => {
    const tv = await openTv(browser, { app: "browse" });
    try {
        await mountHome(tv);
        const cdp = await tv.page.context().newCDPSession(tv.page);
        await cdp.send("Performance.enable");

        await tv.page.locator('[data-focus="home"]').focus();
        await afterPaint(tv);
        await pauseTvClock(tv);

        const startMetrics = await readMetrics(cdp);
        const openTimes: number[] = [];

        // Open and close dropdowns across Movies -> Series -> For You -> Movies -> Series (5 full cycles).
        const tabs = [
            { key: "movies", kind: "library", labelPart: /movies/i },
            { key: "series", kind: "library", labelPart: /series|shows/i },
            { key: "for_you", kind: "for_you", labelPart: /for you/i },
            { key: "movies", kind: "library", labelPart: /movies/i },
            { key: "series", kind: "library", labelPart: /series|shows/i },
        ] as const;
        for (const tab of tabs) {
            await tv.page.locator(`[data-focus="${tab.key}"]`).focus();
            const t0 = performance.now();
            await tv.jump(250);
            await tv.jump(16);
            openTimes.push(performance.now() - t0);
            const state = await tv.page.evaluate((key) => {
                const panel = document.querySelector<HTMLElement>(".skyline-selector:not(.skyline-flyout)");
                const anchor = document.querySelector<HTMLElement>(`[data-focus="${key}"]`);
                return {
                    open: panel !== null && !panel.hidden && panel.childElementCount > 0,
                    expanded: anchor?.getAttribute("aria-expanded") ?? null,
                    kind: panel?.getAttribute("data-menu-kind") ?? null,
                    label: panel?.getAttribute("aria-label") ?? "",
                };
            }, tab.key);
            assert.equal(state.open, true, `dropdown opened for ${tab.key}`);
            assert.equal(state.expanded, "true", `anchor ${tab.key} marked expanded`);
            assert.equal(state.kind, tab.kind, `panel kind matches ${tab.key}`);
            assert.match(state.label, tab.labelPart, `panel label matches ${tab.key}`);
        }
        await tv.page.locator('[data-focus="home"]').focus();
        await tv.jump(16);
        const leavingBackdrop = await tv.page.evaluate(() => {
            const ghost = document.querySelector<HTMLElement>(".skyline-leaving > .skyline-selector-leaving");
            return ghost ? getComputedStyle(ghost).backdropFilter : null;
        });
        await tv.jump(16);

        const endMetrics = await readMetrics(cdp);
        const diff = delta(startMetrics, endMetrics);

        console.log(
            `[perf-budget] top-bar dropdown (5 open/close cycles): layouts=${diff.layouts} recalcs=${diff.styleRecalcs} `
            + `layoutMs=${diff.layoutMs} scriptMs=${diff.scriptMs} `
            + `p50=${percentile(openTimes, 50)}ms p95=${percentile(openTimes, 95)}ms leavingBackdrop=${leavingBackdrop ?? "missing"}`,
        );

        // Tizen divergence (docs/parity-decisions.md "No motion"): a closing dropdown leaves no ghost, so no second backdrop-filter blur runs.
        assert.equal(leavingBackdrop, null, "closing dropdown must not leave a ghost copy");
        assert.ok(diff.layouts <= 35, `expected <= 35 layouts across 5 dropdown cycles, got ${diff.layouts}`);
        assert.ok(diff.styleRecalcs <= 120, `expected <= 120 style recalcs across 5 dropdown cycles, got ${diff.styleRecalcs}`);
    } finally {
        await tv.page.context().close();
    }
});

test("Home horizontal row scroll stays within TV layout/recalc budget (#846)", async () => {
    const tv = await openTv(browser, { app: "browse" });
    try {
        await mountHome(tv, true);
        const cdp = await tv.page.context().newCDPSession(tv.page);
        await cdp.send("Performance.enable");

        const firstCard = tv.page.locator('.browse[data-view="home"] .browse-row').first().locator(".browse-card").first();
        await firstCard.focus();
        await afterPaint(tv);
        await pauseTvClock(tv);

        const startMetrics = await readMetrics(cdp);
        const frameTimes: number[] = [];
        const visitedCards = new Set<string>();

        // Move right 10 cards and back left 4 cards (14 sideways steps, ending deep enough in the row that scrollLeft > 0).
        for (let i = 0; i < 10; i++) {
            const t0 = performance.now();
            await tv.remote(39);
            await tv.jump(16);
            frameTimes.push(performance.now() - t0);
            const current = await tv.focused();
            if (current !== null) visitedCards.add(current);
        }
        for (let i = 0; i < 4; i++) {
            const t0 = performance.now();
            await tv.remote(37);
            await tv.jump(16);
            frameTimes.push(performance.now() - t0);
        }

        const endMetrics = await readMetrics(cdp);
        const diff = delta(startMetrics, endMetrics);
        const finalScrollLeft = await tv.page.locator('.browse[data-view="home"] .browse-row').first().evaluate(node => node.scrollLeft);

        console.log(
            `[perf-budget] home row scroll (14 keys): layouts=${diff.layouts} recalcs=${diff.styleRecalcs} `
            + `layoutMs=${diff.layoutMs} scriptMs=${diff.scriptMs} `
            + `p50=${percentile(frameTimes, 50)}ms p95=${percentile(frameTimes, 95)}ms `
            + `visitedCards=${visitedCards.size} finalScrollLeft=${Math.round(finalScrollLeft)}`,
        );

        assert.ok(visitedCards.size >= 8, `expected horizontal row scroll to focus >= 8 distinct cards, got ${visitedCards.size}`);
        assert.ok(finalScrollLeft > 0, `expected horizontal row scroll to advance scrollLeft, got ${finalScrollLeft}`);

        assert.ok(diff.layouts <= 65, `expected <= 65 layouts across 14 row moves, got ${diff.layouts}`);
        assert.ok(diff.styleRecalcs <= 120, `expected <= 120 style recalcs across 14 row moves, got ${diff.styleRecalcs}`);
    } finally {
        await tv.page.context().close();
    }
});

test("4x CPU-throttled Home row scroll and top-bar sweep keep the same budgets on low-tier TVs (#846)", async () => {
    const tv = await openTv(browser, { app: "browse" });
    let throttled: CDPSession | undefined;
    try {
        await mountHome(tv, true);
        const cdp = await tv.page.context().newCDPSession(tv.page);
        throttled = cdp;
        await cdp.send("Performance.enable");
        // Approximates a low-tier TV CPU such as the CU7095's; the fake clock keeps key timing deterministic.
        await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });

        const firstCard = tv.page.locator('.browse[data-view="home"] .browse-row').first().locator(".browse-card").first();
        await firstCard.focus();
        await afterPaint(tv);
        await pauseTvClock(tv);

        await tv.page.evaluate(() => {
            const state = { closedPanelMutations: 0, trackedNodes: [] as Element[] };
            (window as unknown as { __throttledPerfState?: typeof state }).__throttledPerfState = state;
            const obs = new MutationObserver((records) => { state.closedPanelMutations += records.length; });
            for (const node of document.querySelectorAll(".skyline-selector, .skyline-dropdown-scrim")) {
                state.trackedNodes.push(node);
                obs.observe(node, { attributes: true, childList: true, subtree: true });
            }
            (window as unknown as { __throttledPerfObserver?: MutationObserver }).__throttledPerfObserver = obs;
        });
        const observedPanels = await tv.page.locator(".skyline-selector, .skyline-dropdown-scrim").count();

        const rowRequestsBefore = tv.fake.requests.length;
        const rowStart = await readMetrics(cdp);
        const visitedCards = new Set<string>();
        for (const keyCode of [39, 39, 39, 39, 39, 39, 39, 39, 39, 39, 37, 37, 37, 37]) {
            await tv.remote(keyCode);
            await tv.jump(16);
            const current = await tv.focused();
            if (current !== null) visitedCards.add(current);
        }
        const rowDiff = delta(rowStart, await readMetrics(cdp));
        const rowRequests = tv.fake.requests.length - rowRequestsBefore;
        const finalScrollLeft = await tv.page.locator('.browse[data-view="home"] .browse-row').first().evaluate(node => node.scrollLeft);

        // Rest on the last card so its allowed featured-card read and reply land before the sweep is counted.
        await homeDetailsRead(tv, detailReads(tv).length);
        await tv.eventually(async () => tv.pendingReplies === 0, "featured-card detail reply");
        await tv.page.locator('[data-focus="home"]').focus();
        await tv.jump(16);
        const sweepRequestsBefore = tv.fake.requests.length;
        const sweepStart = await readMetrics(cdp);
        const visitedTabs = new Set<string>();
        for (const keyCode of [39, 39, 39, 39, 39, 37, 37, 37, 37, 37, 39, 39, 39, 39, 39, 37, 37, 37, 37, 37]) {
            await tv.remote(keyCode);
            await tv.jump(16);
            const current = await tv.focused();
            if (current !== null) visitedTabs.add(current);
        }
        const sweepDiff = delta(sweepStart, await readMetrics(cdp));
        const sweepRequests = tv.fake.requests.length - sweepRequestsBefore;
        const { closedPanelMutations, panelsStillConnected } = await tv.page.evaluate(() => {
            const win = window as unknown as {
                __throttledPerfObserver?: MutationObserver;
                __throttledPerfState?: { closedPanelMutations: number; trackedNodes: Element[] };
            };
            const state = win.__throttledPerfState;
            if (win.__throttledPerfObserver && state) {
                state.closedPanelMutations += win.__throttledPerfObserver.takeRecords().length;
                win.__throttledPerfObserver.disconnect();
            }
            return {
                closedPanelMutations: state?.closedPanelMutations ?? -1,
                panelsStillConnected: state !== undefined && state.trackedNodes.length > 0 && state.trackedNodes.every((node) => node.isConnected),
            };
        });

        console.log(
            `[perf-budget] 4x CPU throttle: row layouts=${rowDiff.layouts} recalcs=${rowDiff.styleRecalcs} layoutMs=${rowDiff.layoutMs} scriptMs=${rowDiff.scriptMs}; `
            + `sweep layouts=${sweepDiff.layouts} recalcs=${sweepDiff.styleRecalcs} layoutMs=${sweepDiff.layoutMs} scriptMs=${sweepDiff.scriptMs}; `
            + `requests=${rowRequests}/${sweepRequests} closedPanelMutations=${closedPanelMutations} observedPanels=${observedPanels}`,
        );

        assert.ok(observedPanels >= 1, "closed dropdown selector must exist so the mutation check is non-vacuous");
        assert.equal(panelsStillConnected, true, "observed closed dropdown panels must remain connected instead of being replaced");
        assert.ok(visitedCards.size >= 8, `expected throttled row scroll to focus >= 8 distinct cards, got ${visitedCards.size}`);
        assert.ok(finalScrollLeft > 0, `expected throttled row scroll to advance scrollLeft, got ${finalScrollLeft}`);
        assert.ok(visitedTabs.size >= 4, `expected throttled top-bar sweep to traverse >= 4 distinct tabs, visited ${[...visitedTabs].join(",")}`);
        assert.equal(rowRequests, 0, "throttled row scroll must send zero network requests");
        assert.equal(sweepRequests, 0, "throttled top-bar sweep must send zero network requests");
        assert.equal(closedPanelMutations, 0, "closed dropdown panel must not mutate under CPU throttling");
        // Throttling slows each frame but must not add work: the unthrottled budgets still hold.
        assert.ok(rowDiff.layouts <= 65, `expected <= 65 layouts across 14 throttled row moves, got ${rowDiff.layouts}`);
        assert.ok(rowDiff.styleRecalcs <= 120, `expected <= 120 style recalcs across 14 throttled row moves, got ${rowDiff.styleRecalcs}`);
        assert.ok(sweepDiff.layouts <= 25, `expected <= 25 layouts across 20 throttled top-bar moves, got ${sweepDiff.layouts}`);
        assert.ok(sweepDiff.styleRecalcs <= 120, `expected <= 120 style recalcs across 20 throttled top-bar moves, got ${sweepDiff.styleRecalcs}`);
    } finally {
        await throttled?.send("Emulation.setCPUThrottlingRate", { rate: 1 }).catch(() => undefined);
        await tv.page.context().close();
    }
});
