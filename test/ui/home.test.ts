import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Browser } from "playwright";
import { createServer } from "node:http";
import { once } from "node:events";
import { build } from "esbuild";
import { FakeCalendar } from "../native/support/fakeCalendar.ts";
import { FakeHome } from "../native/support/fakeHome.ts";
import { FakeDetails } from "../native/support/fakeDetails.ts";
import { problem } from "../native/support/fakeSilo.ts";
import { FakeSettings } from "../native/support/fakeSettings.ts";
import { type SettingsKey, HIDDEN_KEY, QUALITY_KEY, TITLE_ART_KEY } from "../../src/contracts/v2/settings.ts";

const CARD_OVERLAYS_KEY = "ui.card_overlays" as SettingsKey;
const CARD_OVERLAYS_ENABLED_KEY = "ui.card_overlays_enabled" as SettingsKey;
const CARD_PRESENTATION_KEY = "ui.card_presentation" as SettingsKey;
import { afterPaint, detailReads, homeDetailsRead, jumpUntil, launchBrowser, openTv, pauseTvClock, readLive, type Tv } from "./support/tv.ts";

let browser: Browser;
before(async () => { browser = await launchBrowser(); });
after(async () => { await browser.close(); });

/** Every distinct title Home drew. */
const homeTitles = (tv: Tv): Promise<string[]> => tv.page.locator('[data-view="home"] [data-section] .browse-card:not(.skyline-explore)').evaluateAll(nodes => [...new Set(nodes.map(node => node.getAttribute("data-focus") ?? ""))]);
const detailsRead = homeDetailsRead;

journey("an explicit Home access refusal removes hydrated cached rows", async tv => {
    await tv.page.route("**/api/v2/home/sections**", route => route.fulfill({ status: 403, contentType: "application/problem+json", body: JSON.stringify({ type: "about:blank", title: "Forbidden", status: 403 }) }));
    await tv.page.evaluate(() => { window.browseHarness.destroy(); window.browseHarness.mount(); });
    await tv.page.locator('[data-view="home:failed"]').waitFor();
    assert.equal((await homeTitles(tv)).length, 0);
    assert.equal(await tv.page.locator('.browse-card').count(), 0);
});

journey("Home retains cached rows after remount offline and refreshes on recovery", async tv => {
    // Round trips otherwise advance the page clock, so the 15s poll can start a request
    // that the following jump then expires. Pausing leaves that request's timeout alone.
    await pauseTvClock(tv);
    const before = await homeTitles(tv);
    let rejected = 0;
    assert.ok(before.length > 0);
    await tv.page.route("**/api/v2/**", route => { rejected++; return route.abort("connectionrefused"); });
    await tv.page.evaluate(() => { window.browseHarness.destroy(); window.browseHarness.mount(); });
    await tv.eventually(async () => (await homeTitles(tv)).length > 0, "cached Home rows");
    assert.deepEqual(await homeTitles(tv), before);
    // Each failed read retries on a page-clock timer that exists only once the first attempt has failed, and the offline refresh timer only once Home has drawn offline.
    await jumpUntil(tv, 1000, () => tv.page.evaluate(() => window.browseHarness.cacheOffline()), "cached transport failure");
    assert.ok(rejected > 0, "fresh mount attempted reads while unreachable");
    assert.doesNotMatch(await tv.page.locator(".browse").innerText(), /Can't reach server|showing cached content/);
    await tv.page.unroute("**/api/v2/**");
    await jumpUntil(tv, 15000, () => tv.page.evaluate(() => !window.browseHarness.cacheOffline()), "recovered Home");
});

test("browse diagnostics follow the focused item when a view replaces its zones", async () => {
    const page = await browser.newPage();
    try {
        const bundle = await build({ entryPoints: ["src/ui/browseFocus.ts"], bundle: true, format: "iife", globalName: "FocusFixture", target: "chrome108", write: false });
        await page.addScriptTag({ content: bundle.outputFiles[0]?.text ?? "" });
        const observed = await page.evaluate(() => {
            const { FocusHost } = Reflect.get(window, "FocusFixture") as typeof import("../../src/ui/browseFocus.ts");
            const container = document.body.appendChild(document.createElement("main"));
            const host = new FocusHost(container);
            host.listen();
            const button = document.createElement("button");
            const present = (zone: string, element: HTMLElement) => host.show({
                name: "home", content: [element], focus: { zone, key: "card" }, back: undefined,
                zones: [{ id: zone, layout: "row", items: [{ element, key: "card" }] }],
            });
            present("section", button);
            const first = host.focusedZone();
            present("grid", button);
            const moved = host.focusedZone();
            present("nav", document.createElement("button"));
            const replacement = host.focusedZone();
            document.body.appendChild(button).focus();
            const removed = host.focusedZone();
            host.destroy();
            return [first, moved, replacement, removed ?? null];
        });
        assert.deepEqual(observed, ["section", "grid", "nav", null]);
    } finally { await page.close(); }
});

test("Home's placeholder keeps the CSS backing and ThumbHash when a 2D canvas cannot be made", async () => {
    const page = await browser.newPage();
    try {
        const fixture = await build({ entryPoints: [new URL("../../src/ui/heroBackdrop.ts", import.meta.url).pathname], bundle: true, format: "iife", globalName: "HomeBackdropFixture", target: "chrome108", write: false });
        await page.addScriptTag({ content: fixture.outputFiles[0]?.text ?? "" });
        const frame = await page.evaluate(() => {
            const fixture = Reflect.get(window, "HomeBackdropFixture") as typeof import("../../src/ui/heroBackdrop.ts");
            HTMLCanvasElement.prototype.getContext = (() => null) as typeof HTMLCanvasElement.prototype.getContext;
            const backdrop = fixture.heroBackdrop("https://art.invalid/backdrop.jpg", "1QcSHQRnh493V4dIh4eXh1h4kJUI", new Map(), false, true, () => undefined);
            const surface = backdrop.querySelector(".skyline-art-frame");
            return { baked: surface?.classList.contains("hero-art-baked") ?? null, bitmaps: backdrop.querySelectorAll("canvas.hero-art-bitmap").length };
        });
        assert.deepEqual(frame, { baked: false, bitmaps: 0 }, "without a 2D context the frame keeps its stylesheet backing instead of an empty bitmap");
    } finally { await page.context().close(); }
});

test("missing Details artwork renders its tint without an empty image", async () => {
    const page = await browser.newPage();
    try {
        const fixture = await build({ entryPoints: [new URL("../../src/ui/heroBackdrop.ts", import.meta.url).pathname], bundle: true, format: "iife", globalName: "HomeBackdropFixture", target: "chrome108", write: false });
        await page.addScriptTag({ content: fixture.outputFiles[0]?.text ?? "" });
        const content = await page.evaluate(() => {
            const fixture = Reflect.get(window, "HomeBackdropFixture") as typeof import("../../src/ui/heroBackdrop.ts");
            const backdrop = fixture.heroBackdrop("", undefined, new Map(), true);
            return { images: backdrop.querySelectorAll("img").length, frames: backdrop.querySelectorAll(".skyline-art-frame").length, washes: backdrop.querySelectorAll(".skyline-tint-wash").length };
        });
        assert.deepEqual(content, { images: 0, frames: 0, washes: 1 });
    } finally { await page.context().close(); }
});

journey("Details reopens cached metadata while unreachable", async tv => {
    const card = '[data-section="recent/12"] [data-focus="movie:m0004"]';
    await tv.page.locator(card).click();
    await tv.page.locator('[data-view="item:movie:m0004"]').waitFor();
    await tv.remote(10009);
    const enrichmentBefore = detailReads(tv).length;
    await tv.page.evaluate(() => { window.browseHarness.destroy(); window.browseHarness.mount(); });
    await tv.page.locator('[data-view="home"] [data-section]').first().waitFor();
    const titles = await homeTitles(tv);
    await tv.jump(150);
    const focused = await tv.focused();
    await tv.eventually(async () => focused !== null && detailReads(tv).slice(enrichmentBefore).includes(focused), "new Home reads the focused title");
    assert.ok(detailReads(tv).length - enrichmentBefore < titles.length, "a new Home does not reread every visible title");
    await detailsRead(tv);
    await tv.page.route("**/api/v2/**", route => route.abort("connectionrefused"));
    await tv.page.locator(card).click();
    await tv.page.locator('[data-view="item:movie:m0004"] h1').waitFor();
    await jumpUntil(tv, 1000, () => tv.page.evaluate(() => window.browseHarness.cacheOffline("movie:m0004")), "cached transport failure");
    assert.doesNotMatch(await tv.page.locator(".browse").innerText(), /Can't reach server|showing cached content/);
    assert.equal(await tv.page.locator(".details-editorial h1").textContent(), "Movie 0004");
    assert.doesNotMatch(await tv.page.locator(".browse").innerText(), /Could not load|Retry personal|Retry title|Retry related/);
    // Movie 0004 has a poster and no backdrop; TVDetailHero leaves the art out and keeps the page tint.
    assert.ok(await tv.page.locator('.details-page-wash').count() > 0);
    assert.equal(await tv.page.locator('.details-hero .skyline-backdrop').count(), 0);
});

journey("Home resumes cached recovery after a hidden retry deadline", async tv => {
    await tv.page.route("**/api/v2/**", route => route.abort("connectionrefused"));
    await tv.page.evaluate(() => { window.browseHarness.destroy(); window.browseHarness.mount(); });
    await jumpUntil(tv, 1000, () => tv.page.evaluate(() => window.browseHarness.cacheOffline()), "cached transport failure");
    await tv.page.evaluate(() => {
        Object.defineProperty(document, "hidden", { configurable: true, value: true });
        Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
        document.dispatchEvent(new Event("visibilitychange"));
    });
    await tv.jump(20000);
    await tv.page.unroute("**/api/v2/**");
    await tv.page.evaluate(() => {
        Object.defineProperty(document, "hidden", { configurable: true, value: false });
        Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
        document.dispatchEvent(new Event("visibilitychange"));
    });
    await tv.eventually(() => tv.page.evaluate(() => !window.browseHarness.cacheOffline()), "foreground recovery");
});

journey("automatic cached Details recovery preserves an open More panel", async tv => {
    const card = '[data-section="recent/12"] [data-focus="movie:m0004"]';
    await tv.page.locator(card).click();
    await tv.page.locator('[data-view="item:movie:m0004"]').waitFor();
    await tv.remote(10009);
    await tv.page.route("**/api/v2/**", route => route.abort("connectionrefused"));
    await tv.page.locator(card).click();
    await tv.jump(35000);
    await tv.page.locator('[data-focus="more"]').waitFor();
    await tv.page.locator('[data-focus="more"]').click();
    const panel = tv.page.getByRole("dialog", { name: "More", exact: true });
    await panel.waitFor();
    await tv.jump(16000);
    assert.equal(await panel.count(), 1, "recovery never closes an active control");
    await tv.remote(10009);
    await tv.page.unroute("**/api/v2/**");
    await tv.jump(35000);
    await tv.eventually(() => tv.page.evaluate(() => !window.browseHarness.cacheOffline("movie:m0004")), "recovery after panel closes");
});

journey("Details retries a recovery response deferred by a newly opened control", async tv => {
    await tv.page.locator('[data-section="recent/12"] [data-focus="movie:m0004"]').click();
    await tv.page.locator('[data-view="item:movie:m0004"]').waitFor();
    await tv.remote(10009);
    await tv.page.route("**/api/v2/**", route => route.abort("connectionrefused"));
    await tv.page.locator('[data-section="recent/12"] [data-focus="movie:m0004"]').click();
    await tv.jump(35000);
    await tv.page.locator('[data-focus="more"]').waitFor();
    await tv.eventually(() => tv.page.evaluate(() => window.browseHarness.cacheOffline("movie:m0004")), "Details transport failure settled");
    await tv.page.unroute("**/api/v2/**");
    const path = "/catalog/items/movie%3Am0004";
    const held = tv.fake.hold(path, true);
    const reads = (): number => tv.fake.requests.filter(request => request.path.startsWith(path)).length;
    const before = reads();
    await tv.jump(16000);
    await tv.eventually(async () => reads() > before, "recovery in flight");
    await tv.page.locator('[data-focus="more"]').click();
    await tv.page.getByRole("dialog", { name: "More", exact: true }).waitFor();
    const response = tv.page.waitForResponse(reply => new URL(reply.url()).pathname === `/api/v2${path}`);
    held.release();
    assert.equal(await (await response).finished(), null);
    await tv.jump(0);
    await tv.eventually(() => tv.page.evaluate(() => !window.browseHarness.cacheOffline("movie:m0004")), "successful recovery deferred");
    const deferred = reads();
    await tv.remote(10009);
    await tv.eventually(async () => reads() > deferred, "idle Details refresh resumes");
});

function sectionReplyProduced(catalog: FakeHome): Promise<void> {
    return new Promise(resolve => {
        const read = catalog.route.bind(catalog);
        catalog.route = (method, path, profile, body) => {
            const reply = read(method, path, profile, body);
            if (path.startsWith("/catalog/query")) resolve();
            return reply;
        };
    });
}

function journey(name: string, body: (tv: Tv, catalog: FakeHome) => Promise<void>, setup?: (catalog: FakeHome) => void, settings?: (settings: FakeSettings, tv: Tv) => void, options: { readonly whileReading?: boolean; readonly beforeMount?: (tv: Tv) => void | Promise<void>; readonly beforeReady?: (tv: Tv) => Promise<void>; readonly readyTimeout?: number } = {}): void {
    test(name, async () => {
        const tv = await openTv(browser, { app: "browse" });
        const catalog = new FakeHome();
        setup?.(catalog);
        tv.fake.catalog = catalog;
        if (settings !== undefined) settings(new FakeSettings(tv.fake), tv);
        try {
            await tv.page.emulateMedia({ reducedMotion: "reduce" });
            await tv.page.evaluate(() => window.browseHarness.connect());
            await tv.eventually(async () => tv.fake.devices.size > 0, "device code");
            tv.fake.approve([...tv.fake.devices.keys()][0] ?? "");
            await tv.jump(5000);
            await tv.eventually(async () => await tv.page.evaluate(() => window.browseHarness.loginPhase) === "signed_in", "sign in");
            await tv.page.evaluate(() => window.browseHarness.selectProfile("p-owner"));
            await options.beforeMount?.(tv);
            await tv.page.evaluate(() => window.browseHarness.mount());
            if (options.beforeReady !== undefined) await options.beforeReady(tv);
            await tv.page.locator('[data-view="home"] [data-section]').first().waitFor(options.readyTimeout === undefined ? undefined : { timeout: options.readyTimeout });
            // The focused card's detail waits for the marquee to rest. Journeys start once that read is out.
            if (options.whileReading !== true) {
                await detailsRead(tv);
                // A late answer repaints the rows and swaps the nodes a test reads or presses; start once the rest has landed.
                await tv.eventually(async () => tv.pendingReplies <= tv.fake.heldReplies, "Home answers delivered");
                await afterPaint(tv);
            }
            await body(tv, catalog);
            assert.deepEqual(tv.console, []);
        } finally { await tv.page.context().close(); }
    });
}

journey("Home keeps one tint wash while its backdrop changes, and a new tint fades in over the old one", async tv => {
    const wash = tv.page.locator(".skyline-wash");
    const bitmap = (): Promise<string> => tv.page.locator(".skyline-wash canvas").last().evaluate(node => (node as HTMLCanvasElement).toDataURL());
    await wash.evaluate(node => node.setAttribute("data-first", ""));
    await tv.eventually(async () => await tv.page.locator(".skyline-marquee-art:not(.skyline-outgoing) .skyline-art-frame").getAttribute("data-art") === "loaded", "first backdrop shown");
    await tv.jump(300);
    const before = await bitmap();
    assert.equal(await tv.page.locator(".skyline-hero-backdrop .skyline-tint-wash").count(), 0, "a backdrop layer carries no wash of its own");
    // The layer is only as big as its art, so it is not a full-screen layer to draw (#515); the top scrim is one shared strip above every layer.
    const box = (selector: string): Promise<number[]> => tv.page.locator(selector).evaluate(node => { const rect = node.getBoundingClientRect(); return [rect.left, rect.top, rect.width, rect.height].map(value => Math.round(value * 10) / 10); });
    assert.deepEqual(await box(".skyline-marquee-art:not(.skyline-outgoing) .skyline-hero-backdrop"), [691.2, 0, 1228.8, 756]);
    assert.deepEqual(await box(".skyline-marquee-art:not(.skyline-outgoing) .skyline-art-frame"), [691.2, 0, 1228.8, 756]);
    assert.deepEqual(await box(".skyline-hero-scrim"), [0, 0, 1920, 190]);
    assert.equal(await tv.page.locator(".skyline-hero-backdrop .skyline-top-scrim").count(), 0);
    assert.equal(await tv.page.evaluate(() => { const z = (selector: string): number => Number(getComputedStyle(document.querySelector(selector) as Element).zIndex); return z(".skyline-hero-scrim") > z(".skyline-hero-backdrop") && z(".skyline-hero-backdrop") > z(".skyline-wash"); }), true, "wash, art, scrim stack in that order");
    await tv.page.keyboard.press("ArrowRight");
    await tv.jump(150);
    await tv.eventually(async () => await tv.page.locator(".skyline-marquee-art.skyline-outgoing").count() === 1, "the next backdrop is swapping in");
    assert.equal(await tv.page.locator(".skyline-wash canvas").count(), 2, "the new wash fades in over the old one");
    // The fading layer's opacity makes it a stacking context, so it must sit at the art's own depth or the shared scrim would fall under it until the fade ends.
    assert.deepEqual(await tv.page.locator(".skyline-marquee-art.skyline-art-enter").evaluate(node => { const style = getComputedStyle(node); return [style.position, style.zIndex]; }), ["absolute", "-2"]);
    // TVRootHeroBackdrop: the art swaps in 0.24 s (SiloTheme.Skyline.marqueeCrossfadeDuration) and the wash behind it blends over
    // 0.7 s (marqueeWashCrossfadeDuration, silo-apple 648091a7), so a change of focus drifts the page colours instead of switching them.
    // The journey runs under Reduce Motion, which turns every animation off in CSS; read the durations the stylesheet sets with motion allowed.
    await tv.page.emulateMedia({ reducedMotion: "no-preference" });
    const duration = (selector: string): Promise<string> => tv.page.locator(selector).evaluate(node => getComputedStyle(node).animationDuration);
    assert.equal(await duration(".skyline-marquee-art.skyline-art-enter"), "0.24s", "the art keeps its 0.24 s swap");
    assert.equal(await duration(".skyline-wash canvas:last-child"), "0.7s", "the wash blends over 0.7 s");
    await tv.jump(300);
    assert.equal(await tv.page.locator(".skyline-marquee-art.skyline-outgoing").count(), 0, "the old art is gone after its 0.24 s");
    assert.equal(await tv.page.locator(".skyline-wash canvas").count(), 2, "the old wash stays until the 0.7 s blend has finished");
    await tv.jump(700);
    assert.equal(await tv.page.locator(".skyline-wash[data-first]").count(), 1, "the same wash element stays");
    assert.equal(await tv.page.locator(".skyline-wash").count(), 1);
    assert.equal(await tv.page.locator(".skyline-wash canvas").count(), 1, "the old bitmap goes once the new one is opaque");
    assert.notEqual(await bitmap(), before, "its colours changed with the backdrop");
}, catalog => {
    const featured = catalog.households.get("p-owner")?.sections.find(row => row.id === "hero/opaque");
    assert.ok(featured);
    featured.items.push("movie:m0005");
    enrichHome(catalog, { "movie:m0004": { backdrop_url: "/art/bd-m4.svg" }, "movie:m0005": { backdrop_url: "/art/bd-m5.svg" } });
});

let heldFirstBackdrop: { release(): void } | undefined;
journey("a backdrop that loads late does not recolour the wash of the one shown now", async tv => {
    const bitmap = (): Promise<string> => tv.page.locator(".skyline-wash canvas").last().evaluate(node => (node as HTMLCanvasElement).toDataURL());
    await tv.page.keyboard.press("ArrowRight");
    await tv.jump(700);
    await tv.eventually(async () => await tv.page.locator(".skyline-marquee-art:not(.skyline-outgoing) .skyline-art-frame").getAttribute("data-art") === "loaded", "the second backdrop is shown");
    const shown = await bitmap();
    heldFirstBackdrop?.release();
    await tv.jump(700);
    await afterPaint(tv);
    assert.equal(await bitmap(), shown, "the first backdrop's sample is for a layer that is gone");
}, catalog => {
    const featured = catalog.households.get("p-owner")?.sections.find(row => row.id === "hero/opaque");
    assert.ok(featured);
    featured.items.push("movie:m0005");
    enrichHome(catalog, { "movie:m0004": { backdrop_url: "/art/bd-m4.svg" }, "movie:m0005": { backdrop_url: "/art/bd-m5.svg" } });
}, undefined, { whileReading: true, beforeMount: tv => {
    let release: () => void = () => undefined;
    const held = new Promise<void>(resolve => { release = resolve; });
    heldFirstBackdrop = { release };
    void tv.page.route("**/art/bd-m4.svg", async route => { await held; await route.fallback(); });
} });

let heldSecondBackdrop: { release(): void } | undefined;
journey("a backdrop's layers exist from the swap and are the same ones after its image is revealed and its fade ends", async tv => {
    const cdp = await tv.page.context().newCDPSession(tv.page);
    await cdp.send("DOM.enable");
    await cdp.send("LayerTree.enable");
    let layers: { layerId: string; backendNodeId?: number; width: number; height: number }[] = [];
    cdp.on("LayerTree.layerTreeDidChange", event => { layers = event.layers ?? []; });
    // The hero's own composited layers, by what each one backs: a layer that comes and goes during a swap is drawn again every time.
    const heroLayers = async (): Promise<string[]> => {
        await tv.page.locator(".skyline-marquee-art:not(.skyline-outgoing) .skyline-backdrop").evaluate(node => node.getBoundingClientRect());
        await tv.jump(50);
        const found: string[] = [];
        for (const layer of layers) {
            if (layer.backendNodeId === undefined) continue;
            const node = (await cdp.send("DOM.describeNode", { backendNodeId: layer.backendNodeId }).catch(() => undefined))?.node;
            const attributes = node?.attributes ?? [];
            const classes = attributes[attributes.indexOf("class") + 1] ?? "";
            if (/skyline-hero-backdrop|skyline-backdrop|skyline-wash-bitmap/.test(classes)) found.push(`${layer.layerId}:${classes.split(" ")[0]}`);
        }
        return found.sort();
    };
    await tv.page.keyboard.press("ArrowRight");
    await tv.jump(700);
    await tv.eventually(async () => await tv.page.locator(".skyline-marquee-art:not(.skyline-outgoing)").count() === 1 && await tv.page.locator(".skyline-marquee-art:not(.skyline-outgoing) .skyline-art-frame").getAttribute("data-art") === "loading", "the second backdrop is swapped in and its image is still out");
    const kinds = (found: string[]): string[] => [...new Set(found.map(layer => layer.split(":")[1] ?? ""))].sort();
    await afterPaint(tv);
    await tv.eventually(async () => kinds(await heroLayers()).length === 3, "the layer tree reports the hero's layers");
    const swapped = await heroLayers();
    assert.deepEqual(kinds(swapped), ["skyline-backdrop", "skyline-hero-backdrop", "skyline-wash-bitmap"], "the image, the layer and the wash are composited before the image arrives");
    heldSecondBackdrop?.release();
    await tv.eventually(async () => await tv.page.locator(".skyline-marquee-art:not(.skyline-outgoing) .skyline-art-frame").getAttribute("data-art") === "loaded", "the image is revealed");
    await tv.jump(1500);
    await afterPaint(tv);
    await tv.eventually(async () => kinds(await heroLayers()).length === 3, "the layer tree reports the hero's layers after the fade");
    const settled = await heroLayers();
    assert.deepEqual(kinds(settled), ["skyline-backdrop", "skyline-hero-backdrop", "skyline-wash-bitmap"]);
    assert.deepEqual(settled.filter(layer => !swapped.includes(layer)), [], "every layer standing after the reveal and the end of the fade was already there when the backdrop swapped in");
}, catalog => {
    const featured = catalog.households.get("p-owner")?.sections.find(row => row.id === "hero/opaque");
    assert.ok(featured);
    featured.items.push("movie:m0005");
    enrichHome(catalog, { "movie:m0004": { backdrop_url: "/art/bd-m4.svg" }, "movie:m0005": { backdrop_url: "/art/bd-m5.svg" } });
}, undefined, { beforeMount: tv => {
    let release: () => void = () => undefined;
    const held = new Promise<void>(resolve => { release = resolve; });
    heldSecondBackdrop = { release };
    void tv.page.route("**/art/bd-m5.svg", async route => { await held; await route.fallback(); });
} });

journey("a backdrop already shown is drawn again when the page's direction changes, so its placeholder fades toward the text", async tv => {
    const frame = tv.page.locator(".skyline-marquee-art:not(.skyline-outgoing) .skyline-art-frame");
    await tv.eventually(async () => await frame.getAttribute("data-art") === "loaded", "first backdrop shown");
    // The placeholder bitmap is opaque on the text side: the right in English, the left in Arabic.
    const sides = (): Promise<{ left: string; right: string }> => tv.page.locator(".skyline-marquee-art:not(.skyline-outgoing) canvas.hero-art-bitmap").evaluate(node => {
        const canvas = node as HTMLCanvasElement;
        const copy = document.createElement("canvas");
        copy.width = canvas.width;
        copy.height = canvas.height;
        const reader = copy.getContext("2d", { willReadFrequently: true });
        reader?.drawImage(canvas, 0, 0);
        const alpha = (x: number): number => reader?.getImageData(x, Math.floor(canvas.height / 2), 1, 1).data[3] ?? -1;
        return { left: alpha(2) > 235 ? "opaque" : alpha(2) < 20 ? "clear" : "partly", right: alpha(canvas.width - 3) > 235 ? "opaque" : alpha(canvas.width - 3) < 20 ? "clear" : "partly" };
    });
    assert.deepEqual(await sides(), { left: "clear", right: "opaque" }, "English fades toward the left");
    await tv.page.evaluate(() => { document.documentElement.setAttribute("dir", "rtl"); });
    await tv.page.locator('[data-focus="home"]').focus();
    await tv.page.locator('[data-section="hero/opaque"] [data-focus="movie:m0004"]').focus();
    await tv.eventually(async () => (await sides()).left === "opaque", "the placeholder is drawn again for the right-to-left page");
    assert.deepEqual(await sides(), { left: "opaque", right: "clear" });
}, catalog => enrichHome(catalog, { "movie:m0004": { backdrop_url: "/art/bd-m4.svg" } }));

journey("only the shared scene's backdrop layers stay composited, so other scenes' marquee art costs no tile memory", async tv => {
    const willChange = (shared: boolean): Promise<string[]> => tv.page.evaluate(shared => {
        const scene = document.createElement("div");
        if (shared) scene.className = "skyline-home";
        scene.innerHTML = '<div class="skyline-marquee"><div class="skyline-marquee-art"><div class="skyline-hero-backdrop"><div class="skyline-art-frame hero-art-surface"><img class="skyline-backdrop" alt=""></div></div></div><canvas class="skyline-wash-bitmap"></canvas></div>';
        document.body.append(scene);
        const read = ["skyline-marquee-art", "skyline-hero-backdrop", "skyline-backdrop", "skyline-wash-bitmap"].map(name => getComputedStyle(scene.querySelector(`.${name}`) as Element).willChange);
        scene.remove();
        return read;
    }, shared);
    assert.deepEqual(await willChange(true), ["opacity", "transform", "opacity", "opacity"], "Home keeps its hero layers composited");
    assert.deepEqual(await willChange(false), ["auto", "auto", "auto", "auto"], "a scene outside it does not");
});

let heldLibraries: { release(): void };
let heldSections: { release(): void };

journey("Home paints its rows while libraries are still out and does not say it is still waiting", async tv => {
    assert.equal(await tv.page.locator('[data-section="recent/12"]').count(), 1);
    assert.equal(await tv.page.getByText("Still waiting for the server.", { exact: true }).count(), 0);
    assert.equal(await tv.page.locator('[data-focus="movies"]').count(), 0, "library tabs wait for their own read");
    heldLibraries.release();
    await tv.eventually(async () => await tv.page.locator('[data-focus="movies"]').count() === 1, "library tabs follow the rows");
}, undefined, undefined, { beforeMount: tv => { heldLibraries = tv.fake.hold("/user/libraries", true); }, readyTimeout: 4000 });

let heldCalendarLibraries: { release(): void };
const focusPlace = (tv: Tv) => tv.page.evaluate(() => ({ key: document.activeElement?.getAttribute("data-focus") ?? null, connected: document.activeElement?.isConnected === true }));
journey("library tabs that arrive on Calendar keep Up on the new bar", async tv => {
    assert.equal(await tv.page.locator('[data-focus="movies"]').count(), 0);
    await tv.page.locator('[data-focus="calendar"]').focus();
    await tv.page.keyboard.press("Enter");
    await tv.eventually(async () => await tv.page.locator('.browse[data-view="calendar"] [data-focus="filter:following"]').count() === 1 && await tv.page.locator('.browse[data-view="calendar"] [data-focus="previous-week"]').count() === 1 && await tv.page.getByText("Loading the week.", { exact: true }).count() === 0, "Calendar settled");
    // The week chevron (`previous-week`) was once the first focusable, and Up from it was expected to land on `calendar`.
    // That press now stops on the filter row (`filter:following`); the bar is the next Up from there.
    await tv.page.locator('[data-focus="filter:following"]').focus();
    heldCalendarLibraries.release();
    await tv.eventually(async () => await tv.page.locator('.browse-nav [data-focus="movies"]').count() === 1, "library tabs on Calendar");
    assert.deepEqual(await focusPlace(tv), { key: "filter:following", connected: true }, "late tabs leave focus on the filter row");
    await tv.page.keyboard.press("ArrowUp");
    assert.deepEqual(await focusPlace(tv), { key: "calendar", connected: true }, "Up from the filter row reaches Calendar; the old assertion expected calendar from previous-week");
}, undefined, undefined, { beforeMount: tv => { heldCalendarLibraries = tv.fake.hold("/user/libraries", true); }, readyTimeout: 4000 });

journey("Up from Calendar's filter row reaches the Calendar tab when library tabs are already on the bar", async tv => {
    await tv.eventually(async () => await tv.page.locator('.browse-nav [data-focus="movies"]').count() === 1, "library tabs before Calendar");
    await tv.page.locator('[data-focus="calendar"]').focus();
    await tv.page.keyboard.press("Enter");
    await tv.eventually(async () => await tv.page.locator('.browse[data-view="calendar"] [data-focus="filter:following"]').count() === 1 && await tv.page.getByText("Loading the week.", { exact: true }).count() === 0, "Calendar settled");
    await tv.page.locator('[data-focus="filter:following"]').focus();
    await tv.page.keyboard.press("ArrowUp");
    assert.deepEqual(await focusPlace(tv), { key: "calendar", connected: true });
});

let heldStaleLibraries: { release(): void };
let hiddenLibrarySettings: FakeSettings;
journey("a delayed Home libraries read cannot remove a library restored in Settings", async tv => {
    assert.equal(await tv.page.locator('[data-focus="movies"]').count(), 0);
    await tv.eventually(async () => tv.fake.requests.some(request => request.path.includes("ui.disabled_library_ids")), "initial hidden-libraries read");
    await tv.page.locator('[data-focus="calendar"]').focus();
    await tv.page.keyboard.press("Enter");
    await tv.eventually(async () => await tv.page.locator('.browse[data-view="calendar"] [data-focus="previous-week"]').count() === 1 && await tv.page.getByText("Loading the week.", { exact: true }).count() === 0, "Calendar settled");
    await tv.page.locator('[data-focus="profiles"]').focus();
    await tv.page.keyboard.press("Enter");
    await tv.page.getByRole("menuitem", { name: "Settings", exact: true }).click();
    await tv.page.locator('[data-focus="subtitles"]').click();
    await tv.page.getByRole("button", { name: /Metadata Language/ }).click();
    await tv.page.getByRole("radio", { name: "fr", exact: true }).click();
    await tv.eventually(async () => hiddenLibrarySettings.profile().get("catalog.metadata_language") === "fr", "metadata language changed");
    await tv.page.locator('[data-focus="metadata-language"]').waitFor();
    await tv.page.getByText("Saving…", { exact: true }).waitFor({ state: "hidden" });
    hiddenLibrarySettings.profile().set(HIDDEN_KEY, []);
    for (let step = 0; step < 4 && await tv.page.locator(".settings").count() > 0; step++) await tv.remote(10009);
    assert.equal(await tv.page.locator(".settings").count(), 0);
    assert.equal(await tv.page.locator('.browse[data-view="home"]').count(), 1);
    assert.equal(await tv.focused(), "home", "Settings Back selects Home");
    await tv.eventually(async () => await tv.page.locator('[data-focus="series"]').count() === 1 && await tv.page.locator('[data-focus="movies"]').count() === 1, "Home refresh restored libraries");
    heldStaleLibraries.release();
    const deadline = performance.now() + 1500;
    do {
        assert.equal(await tv.page.locator('[data-focus="series"]').count(), 1, "the delayed Home libraries read removed restored Series");
        await tv.page.evaluate(() => undefined);
    } while (performance.now() < deadline);
    assert.equal(await tv.page.locator('[data-focus="series"]').count(), 1);
}, catalog => {
    const calendar = new FakeCalendar();
    const read = catalog.route.bind(catalog);
    catalog.route = (method, path, profile, body) => path.startsWith("/calendar") ? calendar.route(method, path, profile, body) : read(method, path, profile, body);
}, settings => {
    hiddenLibrarySettings = settings;
    settings.remainingRows = true;
    settings.profile().set(HIDDEN_KEY, [15]);
}, { beforeMount: tv => {
    tv.fake.extraRoutes.push((method, path) => method === "GET" && path.startsWith("/capabilities/metadata-ai")
        ? { status: 200, body: { revision: "test", allowed: true, state: "available", on_view: "button" } }
        : undefined);
    heldStaleLibraries = tv.fake.hold("/user/libraries", true);
}, readyTimeout: 4000 });

journey("a failed libraries read keeps Home and retries the tabs after the app returns", async tv => {
    const libraryReads = (): number => tv.fake.requests.filter(request => request.path === "/user/libraries").length;
    assert.equal(await tv.page.locator('[data-section="recent/12"]').count(), 1);
    await jumpUntil(tv, 250, async () => libraryReads() >= 2, "libraries read exhausted its retry");
    // The second failure must have landed, or the page is still retrying and ignores the return.
    await tv.eventually(async () => tv.pendingReplies <= tv.fake.heldReplies, "failed libraries reads delivered");
    await afterPaint(tv);
    assert.equal(await tv.page.locator('[data-focus="movies"]').count(), 0);
    await tv.page.locator('[data-focus="calendar"]').focus();
    await tv.page.keyboard.press("Enter");
    await tv.eventually(async () => await tv.page.locator('.browse[data-view="calendar"]').count() === 1, "left Home");
    await tv.page.locator('[data-focus="home"]').focus();
    await tv.page.keyboard.press("Enter");
    await tv.eventually(async () => await tv.page.locator('.browse[data-view="home"] [data-section="recent/12"]').count() === 1, "Home again");
    await tv.eventually(async () => tv.pendingReplies <= tv.fake.heldReplies, "Home answers delivered");
    assert.equal(libraryReads(), 2, "leaving Home and returning does not reread libraries");
    assert.equal(await tv.page.locator('[data-focus="movies"]').count(), 0);
    await tv.page.evaluate(() => {
        Object.defineProperty(document, "hidden", { configurable: true, value: true });
        document.dispatchEvent(new Event("visibilitychange"));
        Object.defineProperty(document, "hidden", { configurable: true, value: false });
        document.dispatchEvent(new Event("visibilitychange"));
    });
    await jumpUntil(tv, 250, async () => await tv.page.locator('[data-focus="movies"]').count() === 1, "library tabs after returning to the app");
    assert.equal(await tv.page.locator('[data-section="recent/12"]').count(), 1);
    assert.ok(libraryReads() > 2);
}, catalog => {
    catalog.failNext("/user/libraries", problem(503, "service_unavailable", "Unavailable"), problem(503, "service_unavailable", "Unavailable"));
});

journey("a failed libraries read after returning to a profile keeps that profile's Movies and Series", async (tv, catalog) => {
    const libraryReads = (): number => tv.fake.requests.filter(request => request.path === "/user/libraries").length;
    await tv.eventually(async () => await tv.page.locator('[data-focus="movies"]').count() === 1 && await tv.page.locator('[data-focus="series"]').count() === 1, "owner library tabs");
    const before = libraryReads();
    catalog.failNext("/user/libraries", problem(503, "service_unavailable", "Unavailable"), problem(503, "service_unavailable", "Unavailable"));
    await tv.page.evaluate(() => window.browseHarness.clearProfile());
    assert.equal(await tv.page.evaluate(() => window.browseHarness.selectProfile("p-owner")), "selected");
    await tv.page.evaluate(() => window.browseHarness.mount());
    await tv.eventually(async () => await tv.page.locator('.browse[data-view="home"] [data-section="recent/12"]').count() === 1, "rows after returning");
    await tv.jump(1000);
    await tv.eventually(async () => libraryReads() >= before + 2, "libraries read exhausted its retry");
    assert.equal(libraryReads(), before + 2, "the failed read is not followed by a successful one");
    assert.equal(await tv.page.locator('[data-focus="movies"]').count(), 1);
    assert.equal(await tv.page.locator('[data-focus="series"]').count(), 1);
    assert.equal(await tv.page.locator('[data-section="recent/12"]').count(), 1);
    assert.equal(await tv.page.getByText("Still waiting for the server.", { exact: true }).count(), 0);
    assert.equal(await tv.page.locator('[data-view="home"] [role="alert"]').count(), 0);
});

journey("a failed libraries read after switching to a restricted profile drops the previous profile's Series", async (tv, catalog) => {
    const libraryReads = (): number => tv.fake.requests.filter(request => request.path === "/user/libraries").length;
    await tv.eventually(async () => await tv.page.locator('[data-focus="series"]').count() === 1, "owner Series tab");
    const before = libraryReads();
    catalog.failNext("/user/libraries", problem(503, "service_unavailable", "Unavailable"), problem(503, "service_unavailable", "Unavailable"));
    await tv.page.evaluate(() => window.browseHarness.clearProfile());
    assert.equal(await tv.page.evaluate(() => window.browseHarness.selectProfile("p-kid", "2468")), "verified");
    await tv.page.evaluate(() => window.browseHarness.mount());
    await tv.eventually(async () => await tv.page.locator('.browse[data-view="home"] [data-section="kids_picks"]').count() === 1, "restricted profile rows");
    await tv.jump(1000);
    await tv.eventually(async () => libraryReads() >= before + 2, "libraries read exhausted its retry");
    assert.equal(libraryReads(), before + 2);
    assert.equal(await tv.page.locator('[data-focus="series"]').count(), 0, "the previous profile's Series stays off the bar");
    assert.equal(await tv.page.locator('[data-focus="movies"]').count(), 0, "this profile has no last-known tabs to keep");
    assert.equal(await tv.page.locator('[data-section="kids_picks"]').count(), 1);
    assert.equal(await tv.page.getByText("Still waiting for the server.", { exact: true }).count(), 0);
    assert.equal(await tv.page.locator('[data-view="home"] [role="alert"]').count(), 0);
});

journey("a delayed Home sections read never says it is still waiting", async tv => {
    assert.equal(await tv.page.locator('[data-section="recent/12"]').count(), 1);
    assert.equal(await tv.page.getByText("Still waiting for the server.", { exact: true }).count(), 0);
}, undefined, undefined, {
    beforeMount: tv => { heldSections = tv.fake.hold("/home/sections", true); },
    beforeReady: async tv => {
        await tv.jump(5000);
        assert.equal(await tv.page.getByText("Still waiting for the server.", { exact: true }).count(), 0);
        heldSections.release();
    },
});

let heldLoadingFocus: { release(): void };
journey("Loading home holds focus on the blank page, and Up and Back reach the bar before the rows do", async tv => {
    const landed = await tv.page.evaluate(() => ({ key: document.activeElement?.getAttribute("data-focus"), connected: document.activeElement?.isConnected === true }));
    assert.deepEqual(landed, { key: "movie:m0004", connected: true });
}, undefined, undefined, {
    beforeMount: tv => { heldLoadingFocus = tv.fake.hold("/home/sections", true); },
    beforeReady: async tv => {
        await tv.eventually(async () => await tv.focused() === "loading", "blank Loading home owns focus");
        assert.equal(await tv.page.locator('[aria-label="Loading home"]').count(), 1);
        const loading = tv.page.locator('[data-view="home:loading"] .home-loading');
        const wordmark = loading.locator("img.auger-loading-wordmark");
        await wordmark.waitFor({ state: "visible" });
        assert.equal(await wordmark.getAttribute("src"), "img/auger-wordmark.png");
        await tv.eventually(async () => await wordmark.evaluate(node => (node as HTMLImageElement).complete && (node as HTMLImageElement).naturalWidth > 0), "Home loading wordmark decoded");
        assert.equal(await loading.locator(".marquee-spinner").isVisible(), true);
        assert.equal(await loading.evaluate(node => (node as HTMLElement).innerText), "");
        await tv.page.keyboard.press("ArrowLeft");
        await tv.page.keyboard.press("ArrowRight");
        await tv.page.keyboard.press("Enter");
        assert.equal(await tv.focused(), "loading", "Left, Right and Enter stay on the blank page");
        await tv.page.keyboard.press("ArrowUp");
        assert.equal(await tv.focused(), "home");
        await tv.page.keyboard.press("ArrowDown");
        assert.equal(await tv.focused(), "loading");
        await tv.remote(10009);
        assert.equal(await tv.focused(), "home", "Back from the blank page lands on Home");
        await tv.page.keyboard.press("ArrowDown");
        assert.equal(await tv.focused(), "loading");
        heldLoadingFocus.release();
    },
    readyTimeout: 4000,
});

let heldBarFocus: { release(): void };
journey("Home rows that arrive while the bar is focused leave focus on Home", async tv => {
    const landed = await tv.page.evaluate(() => ({ key: document.activeElement?.getAttribute("data-focus"), connected: document.activeElement?.isConnected === true }));
    assert.deepEqual(landed, { key: "home", connected: true });
    assert.equal(await tv.page.locator('[data-section="recent/12"]').count(), 1);
}, undefined, undefined, {
    beforeMount: tv => { heldBarFocus = tv.fake.hold("/home/sections", true); },
    beforeReady: async tv => {
        await tv.eventually(async () => await tv.focused() === "loading", "blank page before the rows");
        await tv.page.keyboard.press("ArrowUp");
        assert.equal(await tv.focused(), "home");
        heldBarFocus.release();
    },
    readyTimeout: 4000,
});

let heldHomeLoading: { release(): void };
journey("while Home sections are out, the page is an empty Loading home and the library tabs are already up", async tv => {
    assert.equal(await tv.page.locator('[data-section="recent/12"]').count(), 1);
    assert.equal(await tv.page.locator('[aria-label="Loading home"]').count(), 0);
    assert.equal(await tv.page.locator(".skyline-content").getByRole("heading", { name: "Loading", exact: true }).count(), 0);
}, undefined, undefined, {
    beforeMount: tv => { heldHomeLoading = tv.fake.hold("/home/sections", true); },
    beforeReady: async tv => {
        await tv.eventually(async () => await tv.page.locator('[aria-label="Loading home"]').count() === 1, "empty Loading home page");
        assert.equal(await tv.page.locator(".skyline-content").getByRole("heading", { name: "Loading", exact: true }).count(), 0);
        assert.equal(await tv.page.locator(".skyline-content").getByRole("button", { name: "Profile", exact: true }).count(), 0);
        assert.equal(await tv.page.getByText("Still waiting for the server.", { exact: true }).count(), 0);
        await tv.eventually(async () => await tv.page.locator('[data-focus="movies"]').count() === 1, "library tabs while Home is still loading");
        heldHomeLoading.release();
    },
    readyTimeout: 4000,
});

journey("Home asks for the server's row cap and does not wait on an uncapped sections read", async tv => {
    assert.equal(await tv.page.locator('[data-section="recent/12"]').count(), 1);
    assert.equal(await tv.page.getByText("Still waiting for the server.", { exact: true }).count(), 0);
    const sections = tv.fake.requests.filter(request => request.path.startsWith("/home/sections")).map(request => request.path);
    assert.ok(sections.some(path => path.includes("item_limit=20")), sections.join(" "));
    assert.equal(sections.filter(path => !path.includes("item_limit=")).length, 0, sections.join(" "));
}, catalog => {
    const read = catalog.route.bind(catalog);
    catalog.route = (method, path, profile, body) => {
        const url = new URL(path, "https://fake.invalid");
        if (url.pathname === "/home/capabilities") return { status: 200, body: { state: "available", section_item_limit_max: 100 } };
        return read(method, path, profile, body);
    };
}, undefined, {
    beforeMount: tv => {
        // image_size=small was the list size before sharp Home artwork. Cold Home now asks for large.
        tv.fake.hold("/home/sections?image_size=large", true);
        tv.fake.hold("/home/sections?image_size=large", true);
    },
    readyTimeout: 4000,
});

journey("Home reads sections again without the row cap when the server rejects it", async tv => {
    assert.equal(await tv.page.locator('[data-section="recent/12"]').count(), 1);
    const sections = tv.fake.requests.filter(request => request.path.startsWith("/home/sections")).map(request => request.path);
    // image_size=small was the list size before sharp Home artwork. Cold Home now asks for large.
    assert.deepEqual(sections, ["/home/sections?image_size=large&item_limit=20", "/home/sections?image_size=large"]);
}, catalog => {
    const read = catalog.route.bind(catalog);
    catalog.route = (method, path, profile, body) => {
        const url = new URL(path, "https://fake.invalid");
        if (url.pathname === "/home/capabilities") return { status: 200, body: { state: "available", section_item_limit_max: 100 } };
        if (url.pathname === "/home/sections" && url.searchParams.has("item_limit")) {
            return { status: 422, headers: { "Content-Type": "application/problem+json" }, body: { type: "https://siloserver.org/docs/api/v2/problems/validation_failed", title: "Validation failed", status: 422, errors: [{ location: "query.item_limit", code: "unknown_parameter" }] } };
        }
        return read(method, path, profile, body);
    };
});

let heldRowCap: { release(): void };
journey("returning to Home during a held row-cap read still paints rows", async tv => {
    assert.ok(await tv.page.locator('[data-view="home"] [data-section] .browse-card').count() > 0);
    assert.equal(await tv.page.locator('[data-view="home"] [role="alert"]').count(), 0);
    const caps = tv.fake.requests.filter(request => new URL(request.path, "https://fake.invalid").pathname === "/home/capabilities");
    assert.equal(caps.length, 2, "the return reads the row cap again after the cancelled join");
    const sections = tv.fake.requests.filter(request => request.path.startsWith("/home/sections")).map(request => request.path);
    assert.ok(sections.some(path => path.includes("item_limit=20")), sections.join(" "));
}, catalog => {
    const read = catalog.route.bind(catalog);
    catalog.route = (method, path, profile, body) => {
        const url = new URL(path, "https://fake.invalid");
        if (url.pathname === "/home/capabilities") return { status: 200, body: { state: "available", section_item_limit_max: 100 } };
        return read(method, path, profile, body);
    };
}, undefined, {
    beforeMount: tv => { heldRowCap = tv.fake.hold("/home/capabilities", true); },
    beforeReady: async tv => {
        try {
            await tv.eventually(async () => tv.fake.requests.some(request => new URL(request.path, "https://fake.invalid").pathname === "/home/capabilities"), "row-cap read started");
            assert.equal(await tv.page.locator('[data-view="home"] [data-section]').count(), 0);
            // One turn, so the return joins the read the leave is still cancelling.
            await tv.page.evaluate(() => {
                const press = (key: string): void => {
                    const button = document.querySelector<HTMLButtonElement>(`[data-focus="${key}"]`);
                    if (button === null) throw new Error(`missing ${key}`);
                    button.click();
                };
                press("calendar");
                press("home");
            });
            await tv.eventually(async () => await tv.page.locator('[data-view="home"] [data-section] .browse-card').count() > 0, "Home rows after returning during the held row-cap read");
        } finally { heldRowCap.release(); }
    },
    readyTimeout: 4000,
    whileReading: true,
});

journey("Home keeps the server's row order and shows featured rows as ordinary rows", async tv => {
    assert.deepEqual(await tv.page.locator('[data-section]').evaluateAll(nodes => nodes.map(node => node.getAttribute("data-section"))), ["hero/opaque", "recent/12", "because/opaque", "resume/opaque", "future/opaque", "for/you"]);
    assert.equal(await tv.page.locator('[data-section="hero/opaque"] .browse-section-title').innerText(), "Featured");
    assert.equal(await tv.page.locator('[data-section="hero/opaque"] [data-focus="expand:hero/opaque"]').count(), 1);
    assert.equal(await tv.focused(), "movie:m0004");
    assert.equal(await tv.page.locator('.skyline-marquee h1').innerText(), "Movie 0004");
    assert.deepEqual([...new Set(detailReads(tv))].sort(), ["episode:s1e12", "movie:m0001", "movie:m0004"].sort(), "Continue Watching when the rows load, then the rested hero");
    const count = tv.fake.requests.length;
    await tv.page.keyboard.press("ArrowRight");
    await tv.page.keyboard.press("ArrowDown");
    assert.equal(tv.fake.requests.length, count, "no request before the next card rests");
    assert.equal(tv.fake.requests.filter(request => request.path.startsWith("/recommendations")).length, 0, "no duplicate recommendations feed");
});

journey("Home uses the Apple row band and marquee frame without changing library geometry", async tv => {
    const frames = await tv.page.evaluate(() => {
        const frame = (selector: string): number[] => {
            const rect = document.querySelector(selector)?.getBoundingClientRect();
            if (rect === undefined) throw new Error(`Missing ${selector}`);
            return [rect.x, rect.y, rect.width, rect.height];
        };
        return { rows: frame(".skyline-content"), marquee: frame(".skyline-marquee"), title: frame(".home-section .browse-section-title") };
    });
    assert.deepEqual(frames.rows, [0, 596, 1920, 484]);
    assert.deepEqual(frames.marquee, [88, 256, 880, 280]);
    assert.equal(frames.title[0], 80);
});

journey("Home uses Apple's 360x200 still for TV episode rows and keeps mixed and series rows as 176x264 posters", async tv => {
    const art = async (section: string) => tv.page.locator(`[data-section="${section}"] .browse-card:not(.skyline-explore) .browse-art`).first().evaluate(node => ({
        width: (node as HTMLElement).offsetWidth,
        height: (node as HTMLElement).offsetHeight,
        src: node.querySelector("img")?.getAttribute("src") ?? "",
    }));
    const added = await art("recent-tv");
    assert.deepEqual({ width: added.width, height: added.height }, { width: 360, height: 200 });
    assert.match(added.src, /tv-still\.svg$/);
    assert.equal(await tv.page.locator('[data-section="recent-tv"] .skyline-progress').count(), 1);
    assert.equal(await tv.page.locator('[data-section="recent-tv"] .home-row-glyph').count(), 0);
    assert.equal(await tv.page.locator('[data-section="recent-tv"] .skyline-explore').evaluate(node => (node as HTMLElement).offsetWidth), 360);
    const mixed = await art("recent-mixed");
    assert.deepEqual({ width: mixed.width, height: mixed.height }, { width: 176, height: 264 });
    assert.doesNotMatch(mixed.src, /tv-still/);
    assert.equal((await art("series-only")).width, 176);
    assert.equal((await art("next-up")).width, 360);
    assert.equal((await art("in-progress")).width, 360);
    assert.equal(await tv.page.locator('[data-section="in-progress"] .home-row-glyph').count(), 1);
    assert.equal((await art("recent/12")).width, 176);
    assert.equal((await art("resume/opaque")).width, 360);
}, catalog => {
    const home = catalog.households.get("p-owner");
    assert.ok(home !== undefined);
    home.sections.push(
        { id: "recent-tv", sectionType: "recently_added", title: "Recently Added TV", items: ["episode:s1e11", "episode:s1e12"] },
        { id: "recent-mixed", sectionType: "recently_added", title: "Recently Added", items: ["movie:m0008", "episode:s1e21"] },
        { id: "series-only", sectionType: "recently_added", title: "Series", items: ["series:s1", "series:s2"] },
        { id: "next-up", sectionType: "next_up", title: "Next Up", items: ["movie:m0009"] },
        { id: "in-progress", sectionType: "in_progress", title: "In Progress", items: ["movie:m0010"] },
    );
    enrichHome(catalog, { "episode:s1e11": { backdrop_url: "/art/tv-still.svg", position_seconds: 30, duration_seconds: 1200 }, "episode:s1e12": { backdrop_url: "/art/tv-still.svg" } });
});

journey("a focused Home row sits on the top of Apple's row band", async tv => {
    const placed = () => tv.page.evaluate(() => {
        const band = document.querySelector(".skyline-content")?.getBoundingClientRect();
        const section = document.activeElement?.closest(".home-section")?.getBoundingClientRect();
        if (band === undefined || section === undefined) throw new Error("missing Home row");
        return section.top - band.top;
    });
    const rows = await tv.page.locator('[data-view="home"] [data-section]').count();
    for (let index = 0; index < rows; index += 1) {
        if (index > 0) await tv.page.keyboard.press("ArrowDown");
        const delta = await placed();
        assert.ok(Math.abs(delta) < 0.5, `row ${index} sits ${delta}px off the band top`);
    }
});

journey("Home caps each shelf at Apple's 20 media cards", async tv => {
    assert.equal(await tv.page.locator('[data-section="recent/12"] .browse-card:not(.skyline-explore)').count(), 20);
});

journey("expanded rows use the shared section catalog instead of a discrete pager", async (tv, catalog) => {
    await tv.page.locator('[data-focus="expand:recent/12"]').click();
    await tv.page.locator(".section-catalog-title").waitFor();
    await tv.page.locator(".section-catalog-grid .browse-card").first().waitFor();
    assert.equal(await tv.page.locator(".section-catalog-title").textContent(), "Recently Added in Movies");
    assert.equal(catalog.queries[0]?.limit, 60);
    assert.equal(await tv.page.locator(".section-catalog-grid .browse-card").count(), 60);
    assert.equal(await tv.page.getByRole("button", { name: "Next page", exact: true }).count(), 0);
    const reads = catalog.queries.length;
    await tv.page.keyboard.press("ArrowRight");
    assert.equal(catalog.queries.length, reads);
    await tv.remote(10009);
    assert.equal(await tv.focused(), "expand:recent/12");
});

journey("Home's trailing Explore all card is remote reachable and restores its row after Back", async tv => {
    const tile = tv.page.locator('[data-focus="expand:recent/12"]');
    assert.equal(await tile.getAttribute("aria-label"), "Explore all, Recently Added in Movies");
    await tv.page.keyboard.press("ArrowDown");
    assert.equal(await tv.focused(), "movie:m0001");
    for (let move = 0; move < 20; move++) await tv.page.keyboard.press("ArrowRight");
    assert.equal(await tv.focused(), "expand:recent/12");
    const right = await tile.locator(".browse-art").evaluate(node => node.getBoundingClientRect().right);
    assert.ok(right <= 1920, "the last tile remains inside the viewport");
    await tv.page.keyboard.press("Enter");
    await tv.page.locator('[data-view="homeSection:recent/12"] .browse-card').first().waitFor();
    await tv.remote(10009);
    assert.equal(await tv.focused(), "expand:recent/12");
});

journey("Home chrome uses the shared Swift wordmark and control dimensions", async tv => {
    assert.equal(await tv.page.locator(".skyline-wordmark").evaluate(node => node.tagName), "IMG");
    assert.equal(await tv.page.locator(".skyline-wordmark").evaluate(node => node.getBoundingClientRect().width), 96);
    const tab = await tv.page.locator('.skyline-tabs [data-focus="home"]').evaluate(node => {
        const style = getComputedStyle(node);
        return [style.fontSize, style.fontWeight, node.getBoundingClientRect().height];
    });
    // 26 pt semibold times the SF cap-height scale (SiloTheme.swift:189, theme.css --silo-sf-cap-scale).
    assert.deepEqual(tab, ["25.181px", "600", 56]);
    assert.equal(await tv.page.locator(".skyline-profile").evaluate(node => node.getBoundingClientRect().width), 58);
});

journey("Home keeps the packaged font and source weights under a simulator's global stylesheet", async tv => {
    await tv.page.addStyleTag({ content: "* { font-family: SamsungOne; font-weight: 600; }" });
    const subtitle = await tv.page.locator('.home-section [data-focus="movie:m0001"] .browse-card-subtitle').first().evaluate(node => {
        const style = getComputedStyle(node);
        return [style.fontFamily, style.fontWeight];
    });
    assert.match(subtitle[0] ?? "", /Inter/);
    assert.equal(subtitle[1], "400");
    assert.equal(await tv.page.locator(".home-section .browse-card:focus .browse-card-subtitle").evaluate(node => getComputedStyle(node).fontWeight), "400");
});

journey("Home fills omitted marquee rating and runtime from detail but preserves row values", async tv => {
    const meta = tv.page.locator(".skyline-marquee-layer:not(.skyline-outgoing) .skyline-meta-line");
    await tv.eventually(async () => (await meta.innerText()).includes("1h 54m"), "detail runtime");
    assert.equal(await meta.locator(".skyline-chip").innerText(), "R");
    const reads = tv.fake.requests.length;
    await tv.page.keyboard.press("ArrowRight");
    await tv.jump(300);
    assert.equal(await meta.locator(".skyline-chip").innerText(), "PG");
    assert.match(await meta.innerText(), /1h 39m/);
    assert.equal(detailReads(tv).filter(id => id === "movie:m0005").length, 1, "resting reads the newly focused card once");
    assert.equal(tv.fake.requests.length, reads + 1, "that detail read is the only new request");
}, catalog => {
    const featured = catalog.households.get("p-owner")?.sections.find(row => row.id === "hero/opaque");
    assert.ok(featured);
    featured.items.push("movie:m0005");
    enrichHome(catalog, { "movie:m0004": { runtime: undefined, duration_seconds: undefined, content_rating: undefined }, "movie:m0005": { runtime: 99, content_rating: "PG" } });
    enrichDetails(catalog, { "movie:m0004": { runtime: 114, content_rating: "R" }, "movie:m0005": { runtime: 114, content_rating: "R" } });
});

for (const [cors, thumbhash] of [[true, undefined], [false, undefined], [false, "1QcSHQRnh493V4dIh4eXh1h4kJUI"]] as const) test(`Home backdrop displays cross-origin artwork when palette sampling CORS is ${cors ? "allowed" : "refused"}${thumbhash === undefined ? "" : " with ThumbHash"}`, async () => {
    let samplingRequests = 0;
    const server = createServer((request, response) => {
        if (request.headers.origin !== undefined) samplingRequests++;
        response.writeHead(200, { "Content-Type": "image/svg+xml", ...(cors ? { "Access-Control-Allow-Origin": "*" } : {}) });
        response.end('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="red"/></svg>');
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert.ok(address !== null && typeof address !== "string");
    const url = `http://127.0.0.1:${address.port}/home.svg`;
    const pageServer = createServer((_request, response) => {
        response.writeHead(200, { "Content-Type": "text/html" });
        response.end("<html><body></body></html>");
    });
    pageServer.listen(0, "127.0.0.1");
    await once(pageServer, "listening");
    const pageAddress = pageServer.address();
    assert.ok(pageAddress !== null && typeof pageAddress !== "string");
    const page = await browser.newPage();
    const failedRequests: string[] = [];
    page.on("requestfailed", request => failedRequests.push(request.failure()?.errorText ?? "unknown network failure"));
    page.on("console", message => { if (message.type() === "error") failedRequests.push(message.text()); });
    try {
        await page.goto(`http://127.0.0.1:${pageAddress.port}/tv`);
        const fixture = await build({ entryPoints: [new URL("../../src/ui/heroBackdrop.ts", import.meta.url).pathname], bundle: true, format: "iife", globalName: "HomeBackdropFixture", target: "chrome108", write: false });
        await page.addScriptTag({ content: fixture.outputFiles[0]?.text ?? "" });
        const sampling = cors
            ? page.waitForResponse(response => response.url() === url && response.request().headers().origin !== undefined)
            : page.waitForEvent("requestfailed", request => request.url() === url && request.headers().origin !== undefined);
        await page.evaluate(({ url, thumbhash }) => {
            const fixture = Reflect.get(window, "HomeBackdropFixture") as typeof import("../../src/ui/heroBackdrop.ts");
            document.body.appendChild(fixture.heroBackdrop(url, thumbhash, new Map()));
        }, { url, thumbhash });
        await Promise.all([sampling, page.waitForFunction(() => document.querySelector<HTMLImageElement>(".skyline-backdrop")?.naturalWidth === 64, undefined, { timeout: 5000 })]).catch((error: unknown) => { throw new Error(`Artwork fixture failed (${failedRequests.join(", ")}); server samples ${samplingRequests}: ${String(error)}`); });
        if (cors) await page.waitForFunction(() => document.querySelector<HTMLElement>(".skyline-tint-wash")?.style.background.includes("255, 0, 0") === true);
        else {
            const background = await page.locator(".skyline-tint-wash").evaluate(node => (node as HTMLElement).style.background);
            if (thumbhash === undefined) assert.equal(background, "rgb(0, 0, 0)");
            else assert.match(background, /linear-gradient/);
        }
        assert.ok(samplingRequests > 0, "an anonymous CORS request samples the image independently of display");
    } finally {
        await page.context().close();
        server.closeAllConnections();
        pageServer.closeAllConnections();
        await Promise.all([server, pageServer].map(server => new Promise<void>((resolve, reject) => server.close(error => error === undefined ? resolve() : reject(error)))));
    }
});

/** Adds contract members (`CatalogItem` at the pinned SOURCE) the synthetic Home cards lack. */
function enrichHome(catalog: FakeHome, extra: Record<string, Record<string, unknown>>): void {
    const route = catalog.route.bind(catalog);
    catalog.route = (method, path, profile, body) => {
        const reply = route(method, path, profile, body);
        if (!path.startsWith("/home/sections") || reply?.status !== 200) return reply;
        const response = reply.body as { sections: { items: Record<string, unknown>[] }[] };
        return { ...reply, body: { ...response, sections: response.sections.map(row => ({ ...row, items: row.items.map(item => ({ ...item, ...extra[String(item.content_id)] })) })) } };
    };
}

/** Adds item-detail members (`CatalogItemDetail` at the pinned SOURCE) to the synthetic detail answers. */
function enrichDetails(catalog: FakeHome, extra: Record<string, Record<string, unknown>>): void {
    const route = catalog.route.bind(catalog);
    catalog.route = (method, path, profile, body) => {
        const reply = route(method, path, profile, body);
        const id = /^\/catalog\/items\/([^?]+)/.exec(path)?.[1];
        const fields = id === undefined ? undefined : extra[decodeURIComponent(id)];
        return fields === undefined || reply?.status !== 200 ? reply : { ...reply, body: { ...(reply.body as Record<string, unknown>), ...fields } };
    };
}

const savedFile = (resolution: string, extra: Record<string, unknown>) => ({ file_id: "chosen", resolution, codec_video: "hevc", codec_audio: "eac3", hdr: false, container: "mkv", file_size: 1, duration: 1200, bitrate: 1, added_at: "2026-01-01T00:00:00Z", ...extra });
const detailFields = {
    // Continue Watching: the episode's last-played file is a Dolby Vision 4K encode with 5.1 EAC3.
    "episode:s1e12": { versions: [savedFile("1080p", { file_id: "43" }), savedFile("2160p", { hdr: true, video_tracks: [{ dolby_vision: "dvhe.08.06", dv_config_present: true, dv_bl_compat_id_present: true, interlaced: false }], audio_tracks: [{ codec: "eac3", channels: 6, layout: "5.1(side)", default: true }] })] },
    // The movie's last file is gone, so its row summary stays.
    "movie:m0001": { user_data: { played: false, last_file_id: "deleted", position_seconds: 321.5 } },
    "movie:m0005": { air_date: "2026-03-12", cast: [{ name: "Anna Torv", character: "Tess", order: 2 }, { name: "Pedro Pascal", character: "Joel", order: 0 }, { name: "Gabriel Luna", character: "Tommy", order: 3 }, { name: "Bella Ramsey", character: "Ellie", order: 1 }] },
};

const heroFields = {
    "episode:s1e12": { content_rating: "tv-14", runtime: 22, duration_seconds: 1320, position_seconds: 480, overlay_summary: { resolution: "1080P", audio: "aac stereo" }, series_backdrop_url: "/art/series%3As1.svg", backdrop_url: "/art/still.svg" },
    "movie:m0001": { content_rating: "R", runtime: 170, overlay_summary: { resolution: "2160p", hdr: "Dolby Vision", audio: "TrueHD Atmos" } },
    "movie:m0005": { user_state: { played: true, is_favorite: false, in_watchlist: false, not_interested: false } },
};

journey("Home marquee headlines episodes with their series and shows rating, meta and file chips without an eyebrow", async tv => {
    const requests = tv.fake.requests.length;
    await tv.page.locator('[data-section="resume/opaque"] [data-focus="episode:s1e12"]').focus();
    await tv.jump(300);
    const layer = tv.page.locator(".skyline-marquee-layer:not(.skyline-outgoing)");
    assert.equal(await layer.locator("h1").innerText(), "Harbor Lights");
    assert.equal(await layer.locator(".skyline-eyebrow").count(), 0, "no visible eyebrow");
    assert.equal(await layer.locator(".skyline-row-name").textContent(), "Continue Watching", "row name stays for screen readers");
    assert.deepEqual(await layer.locator(".skyline-meta-line > *").allTextContents(), ["TV-14", "S1 E2 · Harbor Lights chapter 1.2 · 22m · 14m left"]);
    assert.deepEqual(await layer.locator(".skyline-badges > *").allInnerTexts(), ["4K", "DOLBY VISION", "EAC3 5.1"], "the file this viewer last played, not the best file");
    assert.equal(await layer.locator(".skyline-detail-line").textContent(), "Al Pacino", "the pinned detail fixture's billed cast, no air date");
    assert.match(await tv.page.locator(".skyline-marquee-art:not(.skyline-outgoing) .skyline-backdrop").getAttribute("src") ?? "", /\/art\/series%3As1\.svg$/, "episodes use the series backdrop, not the still");
    await tv.page.locator('[data-section="resume/opaque"] [data-focus="movie:m0001"]').focus();
    await tv.jump(300);
    assert.equal(await layer.locator("h1").innerText(), "Movie 0001");
    assert.deepEqual(await layer.locator(".skyline-meta-line > *").allTextContents(), ["R", "1991 · Crime · 2h 50m"]);
    assert.deepEqual(await layer.locator(".skyline-badges > *").allInnerTexts(), ["4K", "DOLBY VISION", "ATMOS"]);
    await tv.page.locator('[data-section="recent/12"] [data-focus="movie:m0005"]').focus();
    await tv.jump(300);
    await tv.eventually(async () => (await layer.locator(".skyline-meta-line").innerText()).includes("1h 30m"), "rested runtime");
    assert.deepEqual(await layer.locator(".skyline-meta-line > *").allTextContents(), ["1995 · Crime · 1h 30m"]);
    await tv.eventually(async () => await layer.locator(".skyline-detail-line").textContent() === "Aired Mar 12, 2026 · Pedro Pascal, Bella Ramsey, Anna Torv", "rested detail line");
    assert.equal(await layer.locator(".skyline-badges > *").count(), 0);
    assert.equal(detailReads(tv).filter(id => id === "movie:m0005").length, 1, "the uncached card is read once after it rests");
    assert.equal(tv.fake.requests.length, requests + 1);
}, catalog => { enrichHome(catalog, heroFields); enrichDetails(catalog, detailFields); });

// #401: TVFocusMarquee at silo-apple 85679e7. Text follows focus at once; the backdrop rests 150 ms, a row scroll holds
// it (capped at 320 ms), and new artwork fades in over the old with easeInOut(0.24).
const ART_HASH = "1QcSHQRnh493V4dIh4eXh1h4kJUI";
const marqueeBackdrops = Object.fromEntries(["movie:m0001", "movie:m0002", "movie:m0004", "movie:m0005"].map(id => [id, { backdrop_url: `/art/${encodeURIComponent(id)}.svg` }]));
const marqueeArt = (tv: Tv) => tv.page.locator(".skyline-marquee").evaluate(node => [...node.querySelectorAll(".skyline-marquee-art")].map(layer => {
    const style = getComputedStyle(layer);
    return { art: layer.querySelector("img.skyline-backdrop")?.getAttribute("src")?.split("/").pop() ?? null, outgoing: layer.classList.contains("skyline-outgoing"), fade: style.animationName === "none" ? null : `${style.animationName} ${style.animationDuration} ${style.animationTimingFunction}` };
}));
const marqueeTitles = (tv: Tv) => tv.page.locator(".skyline-marquee .skyline-marquee-layer h1").allInnerTexts();
/** Lets the rest, the row scroll and the crossfade that follows each finish on the paused clock. */
const settleMarquee = async (tv: Tv): Promise<void> => { await tv.jump(1000); await tv.jump(300); };

journey("Home marquee text follows focus at once while only the backdrop waits out the 150 ms rest and crossfades easeInOut", async tv => {
    await tv.page.emulateMedia({ reducedMotion: "no-preference" });
    await pauseTvClock(tv);
    await tv.remote(40);
    await settleMarquee(tv);
    assert.equal(await tv.focused(), "movie:m0001");
    assert.deepEqual((await marqueeArt(tv)).map(layer => layer.art), ["movie%3Am0001.svg"]);
    await tv.remote(39);
    await tv.jump(0);
    assert.equal(await tv.focused(), "movie:m0002");
    assert.deepEqual(await marqueeTitles(tv), ["Movie 0002"], "the new title replaces the old one in the same frame, with no second layer");
    assert.equal(await tv.page.locator(".skyline-marquee-layer").evaluate(node => getComputedStyle(node).animationName), "none", "the text does not fade");
    assert.deepEqual((await marqueeArt(tv)).map(layer => layer.art), ["movie%3Am0001.svg"], "the backdrop stays until focus rests");
    await tv.jump(149);
    assert.deepEqual((await marqueeArt(tv)).map(layer => layer.art), ["movie%3Am0001.svg"]);
    await tv.jump(1);
    const crossing = await marqueeArt(tv);
    assert.deepEqual(crossing.map(layer => [layer.art, layer.outgoing]), [["movie%3Am0001.svg", true], ["movie%3Am0002.svg", false]], "the old backdrop stays under the new one");
    assert.equal(crossing[1]?.fade, "skyline-appear 0.24s ease-in-out", "the rested backdrop fades in with SwiftUI's easeInOut(0.24)");
    await tv.jump(240);
    assert.deepEqual((await marqueeArt(tv)).map(layer => layer.art), ["movie%3Am0002.svg"]);
}, catalog => enrichHome(catalog, marqueeBackdrops));

journey("Home holds a row change's backdrop to Apple's 320 ms cap and starts the new card's detail read at once", async tv => {
    await tv.page.emulateMedia({ reducedMotion: "no-preference" });
    await pauseTvClock(tv);
    await tv.remote(40);
    await settleMarquee(tv);
    assert.equal(await tv.focused(), "movie:m0001");
    const reads = detailReads(tv).length;
    await tv.remote(40);
    await tv.jump(0);
    assert.equal(await tv.focused(), "movie:m0005");
    assert.deepEqual(await marqueeTitles(tv), ["Movie 0005"]);
    // restForRowChange (TVFocusMarquee.swift:818-826): the scroll is the gate, so the read skips the 150 ms rest.
    await tv.eventually(async () => detailReads(tv).slice(reads).includes("movie:m0005"), "row-change detail read");
    await tv.jump(210);
    assert.deepEqual((await marqueeArt(tv)).map(layer => layer.art), ["movie%3Am0001.svg"], "Tizen's 200 ms scroll has settled; Apple's phase is still non-idle");
    await tv.jump(109);
    assert.deepEqual((await marqueeArt(tv)).map(layer => layer.art), ["movie%3Am0001.svg"]);
    await tv.jump(1);
    assert.deepEqual((await marqueeArt(tv)).map(layer => layer.art), ["movie%3Am0001.svg", "movie%3Am0005.svg"], "the swap lands at the 320 ms cap");
    await tv.jump(300);
    // A sideways move after the cap rests 150 ms as usual, and waits for it before reading.
    const before = detailReads(tv).length;
    await tv.remote(39);
    await tv.jump(0);
    assert.equal(detailReads(tv).length, before, "a same-row move reads nothing before it rests");
    await tv.jump(149);
    assert.equal(detailReads(tv).length, before);
}, catalog => enrichHome(catalog, marqueeBackdrops));

journey("a newer focus drops the backdrop an earlier card was still waiting for, so a later scroll cannot replay it", async tv => {
    await tv.page.emulateMedia({ reducedMotion: "no-preference" });
    await pauseTvClock(tv);
    await tv.remote(40);
    await settleMarquee(tv);
    assert.equal(await tv.focused(), "movie:m0001");
    const content = tv.page.locator(".skyline-content");
    // A row scroll is under way while focus moves right to m0002, then into another row before m0002 rests.
    await content.evaluate(node => node.dispatchEvent(new Event("skyline-scroll-start")));
    await tv.page.locator('[data-section="recent/12"] [data-focus="movie:m0002"]').focus();
    await tv.jump(50);
    await tv.page.locator('[data-section="because/opaque"] [data-focus="movie:m0005"]').focus();
    await settleMarquee(tv);
    assert.deepEqual((await marqueeArt(tv)).map(layer => layer.art), ["movie%3Am0005.svg"]);
    await content.evaluate(node => node.dispatchEvent(new Event("skyline-scroll-start")));
    await settleMarquee(tv);
    assert.deepEqual(await marqueeTitles(tv), ["Movie 0005"]);
    assert.deepEqual((await marqueeArt(tv)).map(layer => layer.art), ["movie%3Am0005.svg"], "m0002's cancelled swap never returns");
}, catalog => enrichHome(catalog, marqueeBackdrops));

let cardArtGate: () => void = () => undefined;
journey("card artwork fades in over 0.12 s once it loads, and decoded artwork paints at once", async tv => {
    await tv.page.emulateMedia({ reducedMotion: "no-preference" });
    const image = tv.page.locator(`${POSTER} .browse-art-image`);
    await image.waitFor({ state: "attached" });
    assert.equal(await image.evaluate(node => getComputedStyle(node).opacity), "0", "nothing over the placeholder until the image decodes");
    cardArtGate();
    await tv.eventually(async () => await image.evaluate(node => node.classList.contains("is-loaded")), "loaded artwork");
    assert.deepEqual(await image.evaluate(node => { const style = getComputedStyle(node); return [style.transitionProperty, style.transitionDuration, style.transitionTimingFunction]; }), ["opacity", "0.12s", "ease-out"]);
    const cached = await tv.page.evaluate(src => {
        const probe = document.createElement("img");
        probe.className = "browse-art-image";
        probe.src = src;
        return probe.complete && probe.naturalWidth > 0;
    }, await image.evaluate(node => (node as HTMLImageElement).src));
    assert.equal(cached, true, "the fixture image is decoded and in memory");
    await tv.page.evaluate(() => { window.browseHarness.destroy(); window.browseHarness.mount(); });
    const again = tv.page.locator(`${POSTER} .browse-art-image`);
    await again.waitFor({ state: "attached" });
    // A late Home answer repaints the section and replaces the poster; a style read of the old node reports "". Read once the answers have landed and painted.
    await tv.eventually(async () => tv.pendingReplies === 0, "Home answers delivered");
    await afterPaint(tv);
    const painted = await readLive(tv, (selector: string) => {
        const node = document.querySelector(selector);
        return node === null || !node.isConnected ? null : { cached: node.classList.contains("is-cached"), opacity: getComputedStyle(node).opacity };
    }, `${POSTER} .browse-art-image`, value => value.opacity !== "", "live cached artwork");
    assert.equal(painted.cached, true, "AsyncImageView paints a cached decode with no animation");
    assert.equal(painted.opacity, "1");
}, catalog => enrichHome(catalog, { "movie:m0006": { poster_url: "/art/gated-poster.svg" } }), undefined, { beforeMount: tv => {
    const gate = new Promise<void>(resolve => { cardArtGate = resolve; });
    void tv.page.route("**/art/gated-poster.svg", async route => { await gate; await route.fulfill({ contentType: "image/svg+xml", headers: { "cache-control": "max-age=3600" }, body: '<svg xmlns="http://www.w3.org/2000/svg" width="2" height="3"/>' }); });
} });

let releaseBackdrop: () => void = () => undefined;
journey("Home's backdrop shows its ThumbHash until the image decodes, and keeps it with a film mark when the image fails", async tv => {
    await tv.page.locator('[data-section="recent/12"] [data-focus="movie:m0003"]').focus();
    await tv.jump(150);
    const frame = tv.page.locator(".skyline-marquee-art:not(.skyline-outgoing) .skyline-art-frame");
    await frame.waitFor();
    assert.equal(await frame.getAttribute("data-art"), "loading");
    assert.equal(await frame.locator("canvas.hero-art-bitmap").count(), 1, "AsyncImageView's ThumbHash placeholder, with its backing, as one bitmap");
    assert.equal(await frame.locator("canvas.hero-art-thumbhash").count(), 0);
    assert.equal(await frame.evaluate(node => getComputedStyle(node, "::before").display), "none", "the backing is in the bitmap, not a second layer");
    assert.equal(await frame.locator("canvas.hero-art-bitmap").evaluate(node => getComputedStyle(node).maskImage), "none", "the bitmap carries the art's fade itself");
    assert.equal(await frame.locator(".skyline-backdrop").evaluate(node => getComputedStyle(node).opacity), "0");
    releaseBackdrop();
    await tv.eventually(async () => await frame.getAttribute("data-art") === "failed", "failed backdrop");
    assert.equal(await frame.locator("canvas.hero-art-bitmap").count(), 1);
    assert.equal(await frame.locator(".hero-art-missing .hero-art-glyph").count(), 1, "the .surface style's film mark");
}, catalog => enrichHome(catalog, { "movie:m0003": { backdrop_url: "/art/held-backdrop.svg", backdrop_thumbhash: ART_HASH } }), undefined, { beforeMount: tv => {
    const gate = new Promise<void>(resolve => { releaseBackdrop = resolve; });
    void tv.page.route("**/art/held-backdrop.svg", async route => { await gate; await route.abort(); });
} });

type HeldDecodes = { siloHeldDecodes: { src: string; release(): void }[] };
journey("Home reveals the marquee backdrop, title logo and card art only once each image has decoded, not on load", async tv => {
    const held = (): Promise<string[]> => tv.page.evaluate(() => (window as unknown as HeldDecodes).siloHeldDecodes.map(entry => new URL(entry.src).pathname));
    const poster = tv.page.locator(`${POSTER} .browse-art-image`);
    await tv.eventually(async () => (await held()).includes("/art/decode-poster.svg"), "poster decode requested");
    assert.equal(await poster.evaluate(node => node.classList.contains("is-loaded")), false, "loaded, not yet decoded");
    await tv.page.locator('[data-section="recent/12"] [data-focus="movie:m0003"]').focus();
    await settleMarquee(tv);
    const frame = tv.page.locator(".skyline-marquee-art:not(.skyline-outgoing) .skyline-art-frame");
    await tv.eventually(async () => (await held()).includes("/art/decode-backdrop.svg"), "backdrop decode requested");
    assert.equal(await frame.getAttribute("data-art"), "loading", "the ThumbHash stays until the decode finishes");
    assert.equal(await frame.locator(".skyline-backdrop").evaluate(node => getComputedStyle(node).opacity), "0");
    const logo = tv.page.locator(".skyline-marquee-layer:not(.skyline-outgoing) img.skyline-logo");
    await tv.eventually(async () => (await held()).includes("/art/decode-logo.svg"), "logo decode requested");
    assert.equal(await logo.count(), 0, "the text title stays until the logo decodes");
    await tv.page.evaluate(() => { for (const entry of (window as unknown as HeldDecodes).siloHeldDecodes) entry.release(); });
    await tv.eventually(async () => await frame.getAttribute("data-art") === "loaded", "decoded backdrop");
    await tv.eventually(async () => await poster.evaluate(node => node.classList.contains("is-loaded")), "decoded poster");
    await logo.waitFor();
}, catalog => enrichHome(catalog, { "movie:m0003": { backdrop_url: "/art/decode-backdrop.svg", backdrop_thumbhash: ART_HASH, logo_url: "/art/decode-logo.svg" }, "movie:m0006": { poster_url: "/art/decode-poster.svg" } }), undefined, { beforeMount: async tv => {
    await tv.page.route("**/art/decode-*.svg", route => route.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="9"/>' }));
    await tv.page.evaluate(() => {
        const entries: HeldDecodes["siloHeldDecodes"] = [];
        const decode = HTMLImageElement.prototype.decode;
        HTMLImageElement.prototype.decode = function (this: HTMLImageElement): Promise<void> {
            const decoded = decode.call(this), src = this.src;
            if (!src.includes("/art/decode-")) return decoded;
            return new Promise<void>((resolve, reject) => { entries.push({ src, release: () => { decoded.then(resolve, reject); } }); });
        };
        (window as unknown as HeldDecodes).siloHeldDecodes = entries;
    });
} });

let backdropAttempts = 0;
journey("a backdrop that failed loads again when its card previews again", async tv => {
    const card = tv.page.locator('[data-section="recent/12"] [data-focus="movie:m0003"]');
    await card.focus();
    await tv.jump(150);
    const frame = tv.page.locator(".skyline-marquee-art:not(.skyline-outgoing) .skyline-art-frame");
    await tv.eventually(async () => await frame.getAttribute("data-art") === "failed", "first attempt failed");
    await tv.page.locator('[data-focus="home"]').focus();
    await card.focus();
    await tv.eventually(async () => await frame.getAttribute("data-art") === "loaded", "same artwork retried");
    assert.equal(backdropAttempts, 2);
}, catalog => enrichHome(catalog, { "movie:m0003": { backdrop_url: "/art/flaky-backdrop.svg" } }), undefined, { beforeMount: tv => {
    void tv.page.route("**/art/flaky-backdrop.svg", route => (++backdropAttempts === 1 ? route.abort() : route.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="9"/>' })));
} });

journey("Home cards show their ThumbHash while artwork loads and keep it in place of DefaultArtwork when it fails", async tv => {
    const poster = tv.page.locator(`${POSTER} .browse-art`);
    const still = tv.page.locator('[data-section="resume/opaque"] [data-focus="movie:m0001"] .browse-art');
    for (const art of [poster, still]) {
        await art.locator("canvas.browse-art-thumbhash").waitFor();
        assert.equal(await art.locator(".default-artwork").count(), 0);
    }
    releaseBackdrop();
    for (const art of [poster, still]) {
        await tv.eventually(async () => await art.locator("img").count() === 0, "failed artwork removed");
        assert.equal(await art.locator("canvas.browse-art-thumbhash").count(), 1, "the ThumbHash stays");
        assert.equal(await art.locator(".default-artwork").count(), 0, "no DefaultArtwork over a ThumbHash");
        assert.equal(await art.evaluate(node => node.classList.contains("browse-art-missing")), false);
    }
}, catalog => enrichHome(catalog, { "movie:m0006": { poster_url: "/art/held-poster.svg", poster_thumbhash: ART_HASH }, "movie:m0001": { backdrop_url: "/art/held-still.svg", backdrop_thumbhash: ART_HASH } }), undefined, { beforeMount: tv => {
    const gate = new Promise<void>(resolve => { releaseBackdrop = resolve; });
    void tv.page.route(/\/art\/held-(poster|still)\.svg/, async route => { await gate; await route.abort(); });
} });

journey("a non-episode card on a thumbnail row other than Continue Watching is titled by its series", async tv => {
    const card = tv.page.locator('[data-section="next/opaque"] [data-focus="movie:m0008"]');
    assert.equal(await card.locator(".browse-card-title").innerText(), "Harbor Lights");
    assert.equal(await card.locator(".browse-card-subtitle").innerText(), "Season 2");
}, catalog => {
    catalog.households.get("p-owner")?.sections.push({ id: "next/opaque", sectionType: "next_up", title: "Next Up", items: ["movie:m0008"] });
    enrichHome(catalog, { "movie:m0008": { type: "season", title: "Season 2", series_id: "series:s1", series_title: "Harbor Lights", season_number: 2 } });
});

journey("Home hero and card text use Apple's point sizes times --silo-sf-cap-scale", async tv => {
    const size = (selector: string) => tv.page.locator(selector).first().evaluate(node => parseFloat(getComputedStyle(node).fontSize));
    const near = (actual: number, points: number, what: string) => assert.ok(Math.abs(actual - points * 0.9685) < 0.01, `${what}: ${actual}`);
    near(await size(".skyline-marquee-layer .skyline-title"), 84, "marquee title");
    near(await size(`${POSTER} .browse-card-title`), 24, "card title");
    near(await size(`${POSTER} .browse-card-subtitle`), 20, "card line");
    near(await size('[data-section="recent/12"] .skyline-explore-label'), 24, "Explore all");
});

journey("Explore all has only the shared lift on thumbnail rows, a half-weight outline, and shrinks a label that does not fit, to 80% at most", async tv => {
    const tile = tv.page.locator('[data-section="resume/opaque"] .skyline-explore');
    const art = tile.locator(".browse-art");
    const still = tv.page.locator('[data-section="resume/opaque"] [data-focus="movie:m0001"] .browse-art');
    assert.equal(await still.evaluate(node => getComputedStyle(node).boxShadow), "rgba(0, 0, 0, 0.2) 0px 4px 16px 0px", "EpisodeThumbCard rests at radius 8, y 4");
    assert.equal(await art.evaluate(node => getComputedStyle(node).boxShadow), "none", "no EpisodeThumbCard shadow on the tile");
    assert.deepEqual(await art.evaluate(node => { const style = getComputedStyle(node); return [style.borderTopWidth, style.borderTopColor]; }), ["1px", "rgba(255, 255, 255, 0.04)"]);
    await tile.focus();
    await tv.jump(200);
    assert.equal(await art.evaluate(node => getComputedStyle(node).boxShadow), "rgba(0, 0, 0, 0.45) 0px 8px 36px 0px", "only TVCardOutlineButtonStyle's focused shadow");
    const label = tile.locator(".skyline-explore-label");
    const fitted = (node: Element) => ({ size: parseFloat(getComputedStyle(node).fontSize), overflow: node.scrollWidth - node.clientWidth });
    const base = 24 * 0.9685;
    assert.ok(Math.abs((await label.evaluate(fitted)).size - base) < 0.01, "a label that fits keeps its size");
    const narrow = tv.page.locator('[data-section="hero/opaque"] .skyline-explore-label');
    const shrunk = await narrow.evaluate(fitted);
    assert.ok(shrunk.size < base && shrunk.size >= base * 0.8 - 0.01 && shrunk.overflow <= 1, `a 120px tile shrinks the label to fit, no further than 80%: ${JSON.stringify(shrunk)}`);
}, undefined, undefined, { beforeMount: tv => { void tv.page.addStyleTag({ content: '[data-section="hero/opaque"] .skyline-explore .skyline-explore-tile { width: 120px !important; }' }); } });

journey("Select draws the focused card pressed at 0.97 of its lift until release", async tv => {
    await tv.page.emulateMedia({ reducedMotion: "no-preference" });
    // The computed transform is read at its end value, not mid-way through the 120 ms transition.
    await tv.page.addStyleTag({ content: ".browse-art { transition: none !important; }" });
    const card = tv.page.locator(`${POSTER}`);
    await card.focus();
    await tv.jump(200);
    await tv.down(13);
    await tv.jump(200);
    assert.equal(await card.getAttribute("data-pressed"), "");
    const scale = await card.locator(".browse-art").evaluate(node => new DOMMatrix(getComputedStyle(node).transform).a);
    assert.ok(Math.abs(scale - 1.05 * 0.97) < 0.001, `pressed scale ${scale}`);
    await tv.remote(37);
    assert.equal(await card.getAttribute("data-pressed"), null, "another key ends the press");
    await tv.up(13);
});

journey("Home refreshes the same title's marquee progress after playback", async (tv, catalog) => {
    const id = "episode:s1e12";
    const item = tv.page.locator(`[data-section="resume/opaque"] [data-focus="${id}"]`);
    await item.focus();
    await tv.jump(300);
    const meta = tv.page.locator(".skyline-marquee-layer:not(.skyline-outgoing) .skyline-meta");
    assert.match(await meta.innerText(), /14m left/);
    await tv.remote(415);
    await tv.eventually(async () => await tv.page.evaluate(() => window.browseHarness.plays.length) === 1, "player handoff");
    enrichHome(catalog, { [id]: { position_seconds: 900, progress_updated_at: "after-playback" } });
    await tv.page.evaluate(() => window.browseHarness.resume());
    await tv.jump(300);
    await tv.eventually(async () => /7m left/.test(await meta.innerText()), "refreshed marquee progress");
    assert.equal(await tv.focused(), id);
}, catalog => { enrichHome(catalog, heroFields); enrichDetails(catalog, detailFields); });

for (const failure of ["read", "write"] as const) {
    journey(`Home still loads when its optional image cache cannot ${failure}`, async tv => {
        await tv.page.evaluate(mode => {
            window.browseHarness.destroy();
            window.browseHarness.failPublicStorage(mode === "read", mode === "write");
            window.browseHarness.mount();
        }, failure);
        await tv.page.locator('[data-view="home"] [data-section]').first().waitFor();
        assert.equal(await tv.page.locator('[data-view="home"] .browse-card').count() > 0, true);
    }, catalog => imageCapabilities(catalog, true));
}

journey("a date-labeled series' Home card and marquee name the episode by its air date (silo-apple 5495cdfc)", async tv => {
    const caption = tv.page.locator('[data-section="resume/opaque"] [data-focus="episode:s1e12"] :is(.browse-card-title, .browse-card-subtitle)');
    assert.deepEqual(await caption.allInnerTexts(), ["Harbor Lights", "Nov 20, 2026 · Harbor Lights chapter 1.2"]);
    await tv.page.locator('[data-section="resume/opaque"] [data-focus="episode:s1e12"]').focus();
    await tv.jump(300);
    const layer = tv.page.locator(".skyline-marquee-layer:not(.skyline-outgoing)");
    assert.deepEqual(await layer.locator(".skyline-meta-line > *").allTextContents(), ["TV-14", "Nov 20, 2026 · Harbor Lights chapter 1.2 · 22m · 14m left"]);
}, catalog => enrichHome(catalog, { ...heroFields, "episode:s1e12": { ...heroFields["episode:s1e12"], episode_labels: "air_date", air_date: "2026-11-20" } }));

journey("Home cards caption episodes by series, mark watched titles and label Continue Watching", async tv => {
    const caption = (id: string) => tv.page.locator(`[data-section="resume/opaque"] [data-focus="${id}"] :is(.browse-card-title, .browse-card-subtitle)`).allInnerTexts();
    assert.deepEqual(await caption("episode:s1e12"), ["Harbor Lights", "S01E02 · Harbor Lights chapter 1.2"]);
    assert.deepEqual(await caption("movie:m0001"), ["Movie 0001", "1991"]);
    const watched = tv.page.locator('[data-section="recent/12"] [data-focus="movie:m0005"]');
    assert.equal(await watched.locator(".card-watch-status-played").count(), 1);
    assert.match(await watched.getAttribute("aria-label") ?? await watched.innerText(), /Watched/);
    assert.equal(await tv.page.locator('[data-section="recent/12"] [data-focus="movie:m0006"] .card-watch-status').count(), 0);
    assert.equal(await tv.page.locator('[data-section="resume/opaque"] .browse-section-title .home-row-glyph').count(), 1);
    assert.equal(await tv.page.locator('[data-section="recent/12"] .browse-section-title .home-row-glyph').count(), 0);
    assert.equal(await tv.page.locator('[data-section="resume/opaque"] .browse-section-title').innerText(), "Continue Watching");
}, catalog => enrichHome(catalog, heroFields));

journey("Home lifts the focused poster and Continue Watching still without clipping either", async tv => {
    await tv.page.emulateMedia({ reducedMotion: "no-preference" });
    for (const id of ['[data-section="resume/opaque"] [data-focus="movie:m0001"]', '[data-section="recent/12"] [data-focus="movie:m0004"]']) {
        await tv.page.locator(id).focus();
        await tv.jump(400);
        await tv.page.evaluate(() => { for (const animation of document.getAnimations()) animation.finish(); });
        const box = await tv.page.locator(id).evaluate(card => {
            const art = card.querySelector(".browse-art");
            if (!(art instanceof HTMLElement)) throw new Error("art missing");
            const lifted = art.getBoundingClientRect();
            const clips = [card.closest(".browse-row"), card.closest(".skyline-content")].map(node => node?.getBoundingClientRect());
            const caption = card.querySelector(".browse-card-title")?.getBoundingClientRect();
            return { grew: lifted.width > art.offsetWidth, inside: clips.every(clip => clip !== undefined && lifted.left >= clip.left - 0.5 && lifted.right <= clip.right + 0.5 && lifted.top >= clip.top - 0.5), captionBelow: caption !== undefined && caption.top >= lifted.bottom };
        });
        assert.deepEqual(box, { grew: true, inside: true, captionBelow: true }, id);
    }
}, catalog => enrichHome(catalog, heroFields));

const badgeFields = {
    ...heroFields,
    "movie:m0006": { logo_url: "/art/m0006-logo.svg", rating_imdb: 8.46, rating_tmdb: 6.1, show_status: "returning series", overlay_summary: { resolution: "2160p", hdr: "HDR10", audio: "TrueHD Atmos", release_type: "WEB-DL" } },
    "movie:m0007": { rating_tmdb: 7.04 },
    "episode:s1e12": { ...heroFields["episode:s1e12"], rating_imdb: 9.1 },
};
const POSTER = '[data-section="future/opaque"] [data-focus="movie:m0006"]';
/** Badge texts by position; the bottom corners share rows, where a bottom-right badge is the trailing one. */
const corners = (tv: Tv, card: string) => tv.page.locator(card).evaluate(node => {
    const result: Record<string, (string | null)[]> = {};
    for (const stack of node.querySelectorAll(".card-overlay-stack")) {
        const name = [...stack.classList].find(cls => cls.startsWith("card-overlay-") && cls !== "card-overlay-stack")?.slice("card-overlay-".length) ?? "";
        for (const badge of stack.querySelectorAll(".card-overlay")) {
            const position = name === "bottom" ? (badge.classList.contains("card-overlay-trailing") ? "bottom-right" : "bottom-left") : name;
            (result[position] ??= []).push(badge.textContent);
        }
    }
    return result;
});
const baseline = JSON.stringify({ version: 2, preset: "classic", order: [], items: { resolution: { enabled: false, position: "top-left" }, hdr: { enabled: false, position: "top-left" }, audio: { enabled: false, position: "top-left" }, release_type: { enabled: false, position: "bottom-left" }, rating_imdb: { enabled: true, position: "top-right" } } });
const REGISTRY_DEFAULTS = { "top-left": ["4K", "HDR10", "TrueHD Atmos"], "bottom-left": ["WEB-DL"] };

for (const [size, scale, columns] of [["compact", 0.86, 6], ["standard", 1, 6], ["large", 1.2, 5]] as const) {
    journey(`expanded section ${size} posters fit their tracks and focus columns`, async tv => {
        await tv.page.locator('[data-focus="expand:recent/12"]').click();
        const grid = tv.page.locator(".section-catalog-grid");
        await grid.waitFor();
        const frame = await grid.evaluate(node => {
            const cards = [...node.querySelectorAll<HTMLElement>(".browse-card")];
            const art = cards[0]?.querySelector<HTMLElement>(".browse-art");
            const rects = cards.slice(0, 6).map(card => card.getBoundingClientRect());
            return { width: art?.offsetWidth, gridWidth: (node as HTMLElement).offsetWidth, columns: getComputedStyle(node).gridTemplateColumns.split(" ").length,
                fits: rects.every((rect, index) => index === 0 || rect.top !== rects[index - 1]?.top || rect.left - (rects[index - 1]?.right ?? 0) >= 39) };
        });
        assert.ok(Math.abs((frame.width ?? 0) - 260 * scale) < 1);
        assert.equal(frame.columns, columns);
        assert.equal(frame.gridWidth, Math.max(1664, columns * 260 * scale + (columns - 1) * 40));
        assert.equal(frame.fits, true);
        await tv.page.keyboard.press("ArrowDown");
        assert.equal(await tv.focused(), `movie:m${String(columns + 1).padStart(4, "0")}`);
    }, undefined, settings => settings.profile().set(CARD_PRESENTATION_KEY, { poster_size: size, caption: "title_metadata" }));
}

journey("section captions retain Apple's focus contrast under the simulator font reset", async tv => {
    await tv.page.addStyleTag({ content: "* { font-family: SamsungOne; font-weight: 600; }" });
    await tv.page.locator('[data-focus="expand:recent/12"]').click();
    const cards = tv.page.locator(".section-catalog-grid .browse-card");
    await cards.first().waitFor();
    const styles = await tv.page.locator(".section-catalog").evaluate(root => {
        const read = (selector: string) => { const node = root.querySelector(selector); if (node === null) throw new Error(selector); const style = getComputedStyle(node); return { weight: style.fontWeight, color: style.color, transform: style.transform }; };
        return { title: read(".browse-card:focus .browse-card-title"), subtitle: read(".browse-card:focus .browse-card-subtitle"), resting: read(".browse-card:not(:focus) .browse-card-title"), metadata: read(".browse-card:not(:focus) .browse-card-subtitle"), count: read(".section-catalog-count") };
    });
    assert.equal(styles.title.weight, "500");
    assert.equal(styles.title.color, "rgb(255, 255, 255)");
    assert.equal(styles.subtitle.weight, "400");
    assert.equal(styles.resting.weight, "500");
    assert.equal(styles.resting.color, "rgba(237, 237, 237, 0.45)");
    assert.equal(styles.metadata.weight, "400");
    assert.equal(styles.metadata.color, "rgba(237, 237, 237, 0.32)");
    assert.equal(styles.count.weight, "400");
    assert.equal(styles.title.transform, "none");
});

let heldSectionBadges: { release(): void };
journey("a late section badge answer repaints retained cards without changing focus or depth", async (tv, catalog) => {
    await tv.page.locator('[data-focus="expand:recent/12"]').click();
    const card = tv.page.locator('.section-catalog-grid [data-focus="movie:m0006"]');
    await card.focus();
    assert.ok(await card.locator(".card-overlay").count() > 0);
    const reads = catalog.queries.length;
    heldSectionBadges.release();
    await tv.eventually(async () => await card.locator(".card-overlay").count() === 0, "disabled section badges removed");
    assert.equal(await tv.focused(), "movie:m0006");
    assert.equal(await tv.page.locator(".section-catalog-grid .browse-card").count(), 60);
    assert.equal(catalog.queries.length, reads);
}, catalog => {
    const read = catalog.route.bind(catalog);
    catalog.route = (method, path, profile, body) => {
        const reply = read(method, path, profile, body);
        const response = reply?.body;
        if (path.startsWith("/catalog/query") && reply?.status === 200 && typeof response === "object" && response !== null && "items" in response && Array.isArray(response.items)) {
            return { ...reply, body: { ...response, items: response.items.map((item: unknown) => typeof item === "object" && item !== null ? { ...item, overlay_summary: { resolution: "2160p" } } : item) } };
        }
        return reply;
    };
}, (settings, tv) => { settings.overlayConfig = { enabled: false }; heldSectionBadges = tv.fake.hold("/settings/overlay-config", true); });

for (const [name, configure, expected] of [
    ["the registry defaults when neither the profile nor the administrator chose", () => undefined, REGISTRY_DEFAULTS],
    ["the administrator's baseline when the profile has no document", (settings: FakeSettings) => { settings.overlayConfig = { enabled: true, defaults: baseline }; }, { "right-edge": ["IMDb 8.5"] }],
    ["the profile's document over the administrator's baseline", (settings: FakeSettings) => {
        settings.overlayConfig = { enabled: true, defaults: baseline };
        settings.profile().set(CARD_OVERLAYS_KEY, { version: 2, preset: "square", order: ["show_status", "rating_tmdb"], items: { resolution: { enabled: false, position: "top-left" }, hdr: { enabled: false, position: "top-left" }, audio: { enabled: false, position: "top-left" }, release_type: { enabled: false, position: "bottom-left" }, rating_tmdb: { enabled: true, position: "bottom-right" }, show_status: { enabled: true, position: "bottom-right", accentColor: "#00ff00" } } });
    }, { "bottom-right": ["Returning", "TMDB 6.1"] }],
    ["no badges when the administrator turned them off and the profile has not chosen", (settings: FakeSettings) => { settings.overlayConfig = { enabled: false }; }, {}],
    ["the profile's on over the administrator's off", (settings: FakeSettings) => { settings.overlayConfig = { enabled: false }; settings.profile().set(CARD_OVERLAYS_ENABLED_KEY, true); }, REGISTRY_DEFAULTS],
    ["no badges when the profile turned them off", (settings: FakeSettings) => { settings.profile().set(CARD_OVERLAYS_ENABLED_KEY, false); }, {}],
    ["the registry defaults when the server-wide default cannot be read (nothing known to be off)", (settings: FakeSettings) => { settings.overlayConfig = undefined; }, REGISTRY_DEFAULTS],
    ["no badges when the profile turned them off and the server-wide default cannot be read", (settings: FakeSettings) => { settings.overlayConfig = undefined; settings.profile().set(CARD_OVERLAYS_ENABLED_KEY, false); }, {}],
] as const) {
    journey(`Home poster badges use ${name}`, async tv => {
        await tv.eventually(async () => tv.fake.requests.some(request => request.path.startsWith("/settings/overlay-config")), "badge settings read");
        await tv.jump(300);
        assert.deepEqual(await corners(tv, POSTER), expected);
        assert.equal(await tv.page.locator('[data-section="recent/12"] [data-focus="movie:m0004"] .browse-art').count(), 1, "Home stays usable");
        const otherReads = (): number => tv.fake.requests.filter(request => !request.path.startsWith("/catalog/items/")).length;
        const others = otherReads();
        const beforeIds = detailReads(tv);
        await tv.page.locator(POSTER).focus();
        await tv.page.keyboard.press("ArrowLeft");
        await tv.jump(300);
        const rested = await tv.focused();
        const mediaId = rested !== null && /^(movie|episode|series|season):/.test(rested) ? rested : undefined;
        const expectDetail = mediaId !== undefined && !beforeIds.includes(mediaId);
        // jump() returns before the page's fetch is logged.
        if (mediaId !== undefined && expectDetail) await tv.eventually(async () => detailReads(tv).includes(mediaId), "rested card detail");
        assert.equal(otherReads(), others, "focus moves do not reread badge settings");
        assert.equal(detailReads(tv).length - beforeIds.length, expectDetail ? 1 : 0, "at most the rested card is read");
    }, catalog => enrichHome(catalog, badgeFields), configure);
}

const BADGE_IMAGE = `${"a".repeat(64)}.webp`;
journey("Home poster badges draw the administrator's uploaded image for a matching value", async tv => {
    const image = tv.page.locator(`${POSTER} .card-overlay-value-image img`);
    await tv.eventually(async () => await image.count() === 1, "value image");
    assert.match(await image.getAttribute("src") ?? "", /^https?:\/\/[^/]+\/art\/badge-4k\.svg$/, "the overlay-config image, resolved against the server");
    await tv.eventually(async () => await image.evaluate(node => (node as HTMLImageElement).naturalWidth > 0), "the image loads and stays");
    assert.deepEqual((await corners(tv, POSTER))["top-left"], ["", "HDR10", "TrueHD Atmos"], "the 2160p badge is the image; the others keep their text");
}, catalog => enrichHome(catalog, badgeFields), settings => {
    settings.overlayConfig = { enabled: true, images: [{ ref: BADGE_IMAGE, name: "4K", url: "/art/badge-4k.svg", width: 300, height: 120 }] };
    settings.profile().set(CARD_OVERLAYS_KEY, { version: 2, preset: "classic", order: [], items: { resolution: { enabled: true, position: "top-left", valueImages: { "2160p": BADGE_IMAGE } } } });
});

journey("Home poster badges scale from Apple's 185pt poster and Continue Watching draws Apple's ProgressBar", async tv => {
    await tv.eventually(async () => await tv.page.locator(`${POSTER} .card-overlay`).count() > 0, "badges");
    const sizes = await tv.page.locator(`${POSTER} .card-overlay`).first().evaluate(node => { const style = getComputedStyle(node); return [style.fontSize, style.paddingTop, style.paddingLeft]; });
    assertCapText(sizes[0], 9.51, "classic preset text at 176 / 185");
    assert.equal(await tv.page.locator(`${POSTER} .card-overlay`).first().evaluate(node => (node as HTMLElement).style.getPropertyValue("--card-overlay-border")), "0.95px", "Apple's 1pt strokeBorder at 176 / 185");
    assert.deepEqual(sizes.slice(1), ["2.85px", "8.56px"], "classic preset padding plus the border outside it at 176 / 185");
    const wide = tv.page.locator('[data-section="resume/opaque"] [data-focus="episode:s1e12"]');
    await tv.eventually(async () => JSON.stringify(await corners(tv, '[data-section="resume/opaque"] [data-focus="episode:s1e12"]')) === JSON.stringify({ "top-left": ["4K", "DV", "EAC3"] }), "saved-file badges");
    assert.deepEqual(await corners(tv, '[data-section="resume/opaque"] [data-focus="movie:m0001"]'), { "top-left": ["4K", "Dolby Vision", "TrueHD Atmos"] }, "an unknown last file keeps the summary");
    // ProgressBar.swift: 3pt, radius 2, white 20% track, siloOnSurface fill, flush with the card's bottom edge.
    // EpisodeThumbCard clips it to the 12pt card corner. s1e12 is at 480 of 1320 seconds.
    const bar = await wide.locator(".skyline-progress").evaluate(node => {
        const art = node.parentElement?.getBoundingClientRect();
        const track = node.getBoundingClientRect();
        const fill = node.firstElementChild;
        if (art === undefined || !(fill instanceof HTMLElement)) throw new Error("Missing progress bar");
        const style = getComputedStyle(node);
        const fillStyle = getComputedStyle(fill);
        return {
            height: track.height, radius: style.borderTopLeftRadius, background: style.backgroundColor,
            leftGap: track.left - art.left, rightGap: art.right - track.right, bottomGap: art.bottom - track.bottom,
            fill: fillStyle.backgroundColor, fillRadius: fillStyle.borderTopLeftRadius, share: fill.getBoundingClientRect().width / track.width,
            cardRadius: getComputedStyle(node.parentElement as HTMLElement).borderTopLeftRadius, clip: getComputedStyle(node.parentElement as HTMLElement).overflow,
        };
    });
    assert.deepEqual({ ...bar, share: Math.round(bar.share * 10000) / 10000 }, {
        height: 3, radius: "2px", background: "rgba(255, 255, 255, 0.2)", leftGap: 0, rightGap: 0, bottomGap: 0,
        fill: "rgb(237, 237, 237)", fillRadius: "2px", share: Math.round(480 / 1320 * 10000) / 10000, cardRadius: "12px", clip: "hidden",
    });
}, catalog => { enrichHome(catalog, badgeFields); enrichDetails(catalog, detailFields); }, () => undefined);

const badgePx = (value: number, artWidth: number): number => Math.round(value * artWidth / 185 * 100) / 100;
/** Badge text is Apple's scaled point size times --silo-sf-cap-scale. */
const assertCapText = (actual: string | undefined, points: number, message: string): void => assert.ok(Math.abs(parseFloat(actual ?? "") - points * 0.9685) < 0.01, `${message}: ${actual} for ${points}px`);
/** SF Symbol "tv" layout box at 85% of iconSize 12 (OverlayIcon.swift:29-36 at silo-apple 5780c84) times the poster scale. */
const tvLayout = (artWidth: number): { width: string; height: string } => ({
    width: `${Math.round(12 * 0.85 * 73 / 48 * artWidth / 185 * 100) / 100}px`,
    height: `${Math.round(12 * 0.85 * 58 / 48 * artWidth / 185 * 100) / 100}px`,
});
/** A pill tab on the right rail: the 1pt border sits outside the 4 × 10 padding except on the flush side. */
const pillTab = (artWidth: number): string => `${badgePx(5, artWidth)}px ${badgePx(10, artWidth)}px ${badgePx(5, artWidth)}px ${badgePx(11, artWidth)}px`;

journey("Home headings below a row use Skyline's 14px card padding plus the 10px row gap", async tv => {
    const measured = await tv.page.evaluate(() => {
        const row = document.querySelector('[data-section="resume/opaque"] .browse-row');
        const card = document.querySelector('[data-section="resume/opaque"] .browse-card:not(.skyline-explore)');
        const title = document.querySelector('[data-section="future/opaque"] .browse-section-title');
        if (!(row instanceof HTMLElement) || !(card instanceof HTMLElement) || !(title instanceof HTMLElement)) throw new Error("missing home row");
        return { paddingBottom: getComputedStyle(row).paddingBottom, gap: title.getBoundingClientRect().top - card.getBoundingClientRect().bottom };
    });
    // The previous 24px bottom padding was MediaRow's default vertical padding. Skyline passes rowBandCardVerticalPadding, 14.
    assert.equal(measured.paddingBottom, "14px", "Skyline card strip padding is 14px, not the 24px default");
    assert.ok(Math.abs(measured.gap - 24) < 1, `the next heading is 14px below the landscape card plus the 10px row gap, got ${measured.gap}`);
});

journey("series status badges draw the tv icon at Apple's scaled pill size", async (tv, catalog) => {
    const read = catalog.route.bind(catalog);
    catalog.route = (method, path, profile, body) => {
        const reply = read(method, path, profile, body);
        const response = reply?.body;
        if (!path.startsWith("/catalog/query") || reply?.status !== 200 || typeof response !== "object" || response === null || !("items" in response) || !Array.isArray(response.items)) return reply;
        return { ...reply, body: { ...response, items: response.items.map(item => typeof item === "object" && item !== null ? { ...item, show_status: "returning series" } : item) } };
    };
    const homeArt = 176 * 0.86;
    const badge = tv.page.locator(`${POSTER} .card-overlay`);
    await tv.eventually(async () => await badge.count() > 0, "home status badge");
    const home = await badge.evaluate(node => {
        const icon = node.querySelector("svg");
        const style = getComputedStyle(node);
        const iconStyle = icon === null ? undefined : getComputedStyle(icon);
        return { text: node.textContent, font: style.fontSize, pad: style.padding, radius: style.borderRadius, icon: icon === null || iconStyle === undefined ? undefined : { width: icon.style.width, height: icon.style.height, gap: icon.style.marginRight, used: iconStyle.width } };
    });
    assert.equal(home.text, "Returning");
    assertCapText(home.font, badgePx(10, homeArt), "pill text is fontSize 10 times the poster width over 185");
    assert.equal(home.pad, pillTab(homeArt));
    assert.equal(home.radius, "999px 0px 0px 999px", "the pill preset is a capsule, square against the card edge");
    // SF Symbol "tv" lays out at 73/48 by 58/48 of its point size, 85% of iconSize 12 times the scale.
    const homeIcon = tvLayout(homeArt);
    assert.equal(home.icon?.width, homeIcon.width);
    assert.equal(home.icon?.height, homeIcon.height);
    assert.equal(home.icon?.gap, `${badgePx(4, homeArt)}px`, "icon-to-text spacing is the 4pt HStack spacing times the scale");
    assert.ok(home.icon !== undefined && Math.abs(parseFloat(home.icon.used) - parseFloat(homeIcon.width)) < 0.05);
    assert.equal(await tv.page.locator('[data-section="hero/opaque"] .card-overlay').textContent(), "Ended");
    assert.equal(await tv.page.locator('[data-section="because/opaque"] .card-overlay').textContent(), "Cancelled");
    assert.equal(await tv.page.locator('[data-section="hero/opaque"] .card-overlay svg').count(), 1);
    assert.equal(await tv.page.locator('[data-section="because/opaque"] .card-overlay svg').count(), 1);
    await tv.page.locator('[data-focus="expand:recent/12"]').click();
    const gridCard = tv.page.locator('.section-catalog-grid [data-focus="movie:m0006"]');
    await gridCard.waitFor();
    const grid = await gridCard.locator(".browse-art").evaluate(node => {
        const badge = node.querySelector(".card-overlay");
        const icon = badge?.querySelector("svg");
        if (!(badge instanceof HTMLElement) || icon === null || icon === undefined) return { width: (node as HTMLElement).offsetWidth, badge: undefined };
        const style = getComputedStyle(badge);
        return { width: (node as HTMLElement).offsetWidth, badge: { text: badge.textContent, font: style.fontSize, pad: style.padding, radius: style.borderRadius, icon: { width: icon.style.width, height: icon.style.height, gap: icon.style.marginRight } } };
    });
    const gridArt = 260 * 0.86;
    assert.equal(grid.width, 224, "compact library posters are 260 times 0.86, which rounds to 224");
    assert.equal(grid.badge?.text, "Returning");
    // 10 * 223.6 / 185 is 12.09. The captured 15.8px is not this font size.
    assertCapText(grid.badge?.font, badgePx(10, gridArt), "12.09px text on the 224-wide card, from fontSize 10 times 260*0.86/185");
    assert.equal(grid.badge?.pad, pillTab(gridArt));
    assert.equal(grid.badge?.radius, "999px 0px 0px 999px");
    // The symbol box is wider than iconSize 12 times 260*0.86/185, so it keeps its own width.
    const gridIcon = tvLayout(gridArt);
    assert.equal(grid.badge?.icon?.width, gridIcon.width);
    assert.equal(grid.badge?.icon?.height, gridIcon.height);
    assert.equal(grid.badge?.icon?.gap, `${badgePx(4, gridArt)}px`);
}, catalog => enrichHome(catalog, { ...badgeFields, "movie:m0004": { show_status: "ended" }, "movie:m0005": { show_status: "cancelled" } }), settings => {
    settings.profile().set(CARD_OVERLAYS_KEY, { version: 2, preset: "pill", order: ["show_status"], items: { resolution: { enabled: false, position: "top-left" }, hdr: { enabled: false, position: "top-left" }, audio: { enabled: false, position: "top-left" }, release_type: { enabled: false, position: "bottom-left" }, show_status: { enabled: true, position: "top-right" } } });
    settings.profile().set(CARD_PRESENTATION_KEY, { poster_size: "compact", caption: "title_metadata" });
});

for (const [size, scale] of [["compact", 0.86], ["standard", 1], ["large", 1.2]] as const) journey(`Home ${size} artwork and poster badges follow the profile's TV size`, async tv => {
    const sizes = await tv.page.locator(`${POSTER} .browse-art`).evaluate(node => {
        const badge = node.querySelector<HTMLElement>(".card-overlay");
        return { width: (node as HTMLElement).offsetWidth, height: (node as HTMLElement).offsetHeight, badgeFont: badge === null ? "" : getComputedStyle(badge).fontSize };
    });
    assert.ok(Math.abs(sizes.width - 176 * scale) < 1);
    assert.ok(Math.abs(sizes.height - 264 * scale) < 1);
    assertCapText(sizes.badgeFont, Math.round(10 * 176 * scale / 185 * 100) / 100, "badge text follows the poster scale");
    const still = tv.page.locator('[data-section="resume/opaque"] .browse-art').first();
    assert.ok(Math.abs(await still.evaluate(node => (node as HTMLElement).offsetWidth) - 360 * scale) < 1);
}, catalog => enrichHome(catalog, badgeFields), settings => settings.profile().set(CARD_PRESENTATION_KEY, { poster_size: size, caption: "title_metadata" }));

let posterAnswer: { release(): void };
journey("Compact Continue Watching focus uses Apple's shared 5% lift", async tv => {
    await tv.page.emulateMedia({ reducedMotion: "no-preference" });
    const still = tv.page.locator('[data-section="resume/opaque"] [data-focus="episode:s1e12"]');
    await still.focus();
    await tv.jump(500);
    await tv.page.evaluate(() => { for (const animation of document.getAnimations()) animation.finish(); });
    const frame = await still.locator(".browse-art").boundingBox();
    assert.ok(frame !== null);
    assert.ok(Math.abs(frame.height - 180.6) < 1, `focused still height ${frame.height}`);
}, undefined, settings => settings.profile().set(CARD_PRESENTATION_KEY, { poster_size: "compact", caption: "title_metadata" }));

journey("a late Home poster-size answer resizes existing focus without fetching on navigation", async tv => {
    await tv.page.keyboard.press("ArrowRight");
    const focus = await tv.focused();
    posterAnswer.release();
    await tv.eventually(() => tv.page.locator(".browse").evaluate(node => node.style.getPropertyValue("--poster-scale") === "0.86"), "compact size applied");
    assert.equal(await tv.focused(), focus);
    const requests = tv.fake.requests.length;
    await tv.page.keyboard.press("ArrowRight");
    assert.equal(tv.fake.requests.length, requests);
}, undefined, (settings, tv) => {
    settings.profile().set(CARD_PRESENTATION_KEY, { poster_size: "compact", caption: "title_metadata" });
    posterAnswer = tv.fake.hold("/settings/values/effective?keys=ui.card_presentation", true);
});

let largerPosterAnswer: { release(): void };
journey("late larger Home posters reveal the same focused card at the row edge", async tv => {
    await tv.page.keyboard.press("ArrowDown");
    for (let move = 0; move < 7; move++) await tv.page.keyboard.press("ArrowRight");
    const focus = await tv.focused();
    const reads = tv.fake.requests.length;
    largerPosterAnswer.release();
    await tv.eventually(() => tv.page.locator(".browse").evaluate(node => node.style.getPropertyValue("--poster-scale") === "1.2"), "large size applied");
    await tv.jump(500);
    assert.equal(await tv.focused(), focus);
    const bounds = await tv.page.locator('[data-section="recent/12"] :focus .browse-art').evaluate(node => {
        const art = node.getBoundingClientRect();
        const row = node.closest(".browse-row")?.getBoundingClientRect();
        if (row === undefined) throw new Error("missing focused row");
        return { left: art.left, right: art.right, rowLeft: row.left, rowRight: row.right };
    });
    assert.ok(bounds.left >= bounds.rowLeft && bounds.right <= bounds.rowRight, JSON.stringify(bounds));
    const added = tv.fake.requests.slice(reads).map(request => request.path.split("?")[0]);
    assert.ok(added.every(path => path === `/catalog/items/${encodeURIComponent(focus ?? "")}`), added.join(" "));
    assert.ok(added.length <= 1, "resizing sends no request; resting reads the focused card once");
}, undefined, (settings, tv) => {
    settings.profile().set(CARD_PRESENTATION_KEY, { poster_size: "large", caption: "title_metadata" });
    largerPosterAnswer = tv.fake.hold("/settings/values/effective?keys=ui.card_presentation", true);
});

journey("Home marquee scores titles with IMDb, else TMDB, and never episodes", async tv => {
    const layer = tv.page.locator(".skyline-marquee-layer:not(.skyline-outgoing)");
    const meta = async () => layer.locator(".skyline-meta").evaluate(node => [...node.children].map(child => child.getAttribute("aria-label") ?? child.textContent));
    await tv.page.locator(POSTER).focus();
    await tv.jump(300);
    await tv.eventually(async () => (await meta())[0] === "1996 · Crime · 1h 30m", "rested runtime");
    assert.deepEqual(await meta(), ["1996 · Crime · 1h 30m", " · ", "IMDb 8.5"]);
    assert.deepEqual(await layer.locator(".skyline-rating > *").allTextContents(), ["IMDb", "8.5"]);
    await tv.page.locator('[data-section="for/you"] [data-focus="movie:m0007"]').focus();
    await tv.jump(300);
    await tv.eventually(async () => (await meta())[0] === "1997 · Crime · 1h 30m", "rested runtime");
    assert.deepEqual(await meta(), ["1997 · Crime · 1h 30m", " · ", "TMDB 7.0"]);
    const mark = layer.locator(".skyline-rating img.skyline-rating-logo");
    assert.match(await mark.getAttribute("src") ?? "", /^third-party\/tmdb-logo\.svg$/, "TMDB's approved logo replaces its text mark");
    await tv.eventually(async () => await mark.evaluate(image => (image as HTMLImageElement).naturalWidth > 0), "TMDB logo decoded");
    assert.equal(await layer.locator(".skyline-rating-mark").count(), 0);
    await tv.page.locator('[data-section="resume/opaque"] [data-focus="episode:s1e12"]').focus();
    await tv.jump(300);
    assert.deepEqual(await meta(), ["S1 E2 · Harbor Lights chapter 1.2 · 22m", " · ", "14m left"]);
}, catalog => enrichHome(catalog, badgeFields));

for (const mode of ["on", "off", "pending", "failed"] as const) {
    let hold: { release(): void } | undefined;
    journey(`Home marquee title art ${mode}`, async tv => {
        let logos = 0;
        tv.page.on("request", request => { if (new URL(request.url()).pathname === "/art/m0006-logo.svg") logos++; });
        try {
            await tv.page.locator(POSTER).focus();
            await tv.jump(300);
            const title = tv.page.locator(".skyline-marquee-layer:not(.skyline-outgoing) h1");
            if (mode !== "off") {
                // Apple shows logos unless the last confirmed answer is off: pending and failed reads included.
                await title.locator("img.skyline-logo").waitFor({ timeout: 3000 });
                assert.equal(await title.locator("img").getAttribute("alt"), "Movie 0006");
                assert.equal(logos, 1);
                if (mode === "pending") assert.equal(tv.fake.requests.filter(request => request.path === "/settings/values/effective?keys=ui.title_art").length, 1, "the logo shows while the one title-art read is still held");
                return;
            }
            await tv.jump(300);
            // The title text draws once the settings answer says art is off; wait for it rather than read it after a fixed step.
            await tv.eventually(async () => await title.textContent() === "Movie 0006", "the text title");
            assert.equal(logos, 0, "no logo is requested once the profile's off is known");
        } finally { hold?.release(); }
    }, catalog => enrichHome(catalog, badgeFields), (settings, tv) => {
        if (mode === "off") settings.profile().set(TITLE_ART_KEY as SettingsKey, false);
        if (mode === "pending") hold = tv.fake.hold("/settings/values/effective?keys=ui.title_art", true);
        if (mode === "failed") tv.fake.script("/settings/values/effective?keys=ui.title_art", problem(500, "internal", "Unavailable"));
    });
}

journey("Home poster badges show the registry defaults while their reads are pending, then the administrator's off", async tv => {
    assert.deepEqual(await corners(tv, POSTER), REGISTRY_DEFAULTS, "Apple draws its defaults until the reads answer");
    heldBadges?.release();
    await tv.eventually(async () => JSON.stringify(await corners(tv, POSTER)) === "{}", "administrator off");
}, catalog => enrichHome(catalog, badgeFields), (settings, tv) => { settings.overlayConfig = { enabled: false }; heldBadges = tv.fake.hold("/settings/overlay-config", true); });
let heldBadges: { release(): void } | undefined;

journey("Home reads the rested card once and sends nothing while focus is still moving", async (tv, catalog) => {
    const continuing = ["episode:s1e12", "movie:m0001"];
    // Rows can paint before Playwright records their Continue Watching detail requests.
    await tv.eventually(async () => continuing.every(id => detailReads(tv).includes(id)), "Continue Watching detail reads started");
    assert.deepEqual([...new Set(detailReads(tv))].sort(), [...continuing].sort(), "after first paint only Continue Watching is read");
    await tv.page.keyboard.press("ArrowDown");
    // The first card's own rest may finish on the running clock before that Down replaces it; that read is the landing,
    // not the roll. From here the clock is paused, so the roll below takes no page time.
    await pauseTvClock(tv);
    const landed = [...new Set(detailReads(tv))].sort();
    assert.ok(landed.every(id => continuing.includes(id) || id === "movie:m0004"), `only the landing card can have rested: ${landed.join(", ")}`);
    for (let step = 0; step < 4; step += 1) await tv.page.keyboard.press("ArrowRight");
    let focused = await tv.focused();
    let guard = 0;
    while ((focused === null || continuing.includes(focused) || focused.startsWith("expand:")) && guard < 12) {
        await tv.page.keyboard.press("ArrowRight");
        focused = await tv.focused();
        guard += 1;
    }
    assert.ok(focused !== null && !continuing.includes(focused) && !focused.startsWith("expand:"));
    assert.deepEqual([...new Set(detailReads(tv))].sort(), landed, "fast key moves send no item detail");
    await tv.jump(149);
    assert.equal(detailReads(tv).includes(focused), false, "149 ms is before Apple's rest delay");
    await tv.jump(1);
    await tv.eventually(async () => detailReads(tv).includes(focused), "one request after the rest");
    assert.equal(detailReads(tv).filter(id => id === focused).length, 1);
    const first = focused;
    await tv.page.keyboard.press("ArrowRight");
    const second = await tv.focused();
    assert.ok(second !== null && second !== first);
    const held = tv.fake.hold(`/catalog/items/${encodeURIComponent(second)}`, true);
    try {
        await tv.jump(150);
        await tv.eventually(async () => detailReads(tv).includes(second), "the next rested card's read started");
        await tv.page.keyboard.press("ArrowRight");
        const third = await tv.focused();
        assert.ok(third !== null && third !== second);
        await tv.jump(150);
        await tv.eventually(async () => await tv.page.locator(".skyline-marquee-layer:not(.skyline-outgoing) .skyline-detail-text").innerText() === `Cast ${third}`, "the newer focus fills the marquee");
        held.release();
        await tv.jump(0);
        assert.equal(await tv.page.locator(".skyline-marquee-layer:not(.skyline-outgoing) .skyline-detail-text").innerText(), `Cast ${third}`, "the cancelled card cannot replace it");
        assert.equal(detailReads(tv).filter(id => id === third).length, 1);
    } finally { held.release(); }
}, catalog => {
    const read = catalog.route.bind(catalog);
    catalog.route = (method, path, profile, body) => {
        const reply = read(method, path, profile, body);
        const encoded = /^\/catalog\/items\/([^?]+)/.exec(path)?.[1];
        if (encoded === undefined || reply?.status !== 200) return reply;
        const id = decodeURIComponent(encoded);
        return { ...reply, body: { ...(reply.body as Record<string, unknown>), air_date: undefined, cast: [{ name: `Cast ${id}`, character: "Role", order: 0 }] } };
    };
}, undefined, { whileReading: true, beforeMount: pauseTvClock });

function imageCapabilities(catalog: FakeHome, slotWidths: boolean): void {
    const route = catalog.route.bind(catalog);
    catalog.route = (method, path, profile, body) => path !== "/images/capabilities" ? route(method, path, profile, body) : { status: 200, body: {
        revision: "r1", state: "available", allowed: true, param: "image_size", sizes: ["small", "medium", "large", "original"], widths: {}, original_max_width_px: 3840,
        episode_still_provenance: true, episode_parent_artwork: true, extended_item_artwork: true, season_list_artwork_param: "include_artwork", storage_backend: "local", delivery: "server",
        ...(slotWidths ? { slot_width_params: { poster: "poster_width", backdrop: "backdrop_width", logo: "logo_width", still: "still_width", photo: "photo_width" } } : {}),
    } };
}

/** Named `image_size` values are not numbers. A later answer that only renames one must still refetch, and that refetch keeps `item_limit`. */
function namedArtworkCapabilities(catalog: FakeHome, includeMedium: boolean): void {
    const route = catalog.route.bind(catalog);
    catalog.route = (method, path, profile, body) => {
        const url = new URL(path, "https://fake.invalid");
        if (url.pathname === "/home/capabilities") return { status: 200, body: { state: "available", section_item_limit_max: 100 } };
        if (url.pathname !== "/images/capabilities") return route(method, path, profile, body);
        return { status: 200, body: {
            revision: "r1", state: "available", allowed: true, param: "image_size",
            sizes: includeMedium ? ["small", "medium", "large", "original"] : ["small", "large", "original"],
            widths: {}, original_max_width_px: 3840,
            episode_still_provenance: true, episode_parent_artwork: true, extended_item_artwork: true,
            season_list_artwork_param: "include_artwork", storage_backend: "local", delivery: "server",
            slot_width_params: { poster: "poster_width", backdrop: "backdrop_width", logo: "logo_width", still: "still_width", photo: "photo_width" },
        } };
    };
}

function sectionParams(tv: Tv, imageSize: string, backdrop: string | null): URLSearchParams | undefined {
    return tv.fake.requests.map(request => new URL(request.path, "https://fake.invalid")).find(url => url.pathname === "/home/sections" && url.searchParams.get("image_size") === imageSize && url.searchParams.get("backdrop_width") === backdrop)?.searchParams;
}

let heldNamedArtwork: { release(): void };
journey("a named artwork size still refetches Home and keeps the row cap", async (tv, catalog) => {
    heldNamedArtwork.release();
    await tv.eventually(async () => sectionParams(tv, "medium", "1344")?.get("item_limit") === "20", "medium rows keep the row cap");
    await tv.eventually(() => tv.page.evaluate(() => window.browseHarness.hasImageCapabilityCache()), "medium capability remembered");
    namedArtworkCapabilities(catalog, false);
    heldNamedArtwork = tv.fake.hold("/images/capabilities", true);
    await tv.page.evaluate(() => { window.browseHarness.destroy(); window.browseHarness.mount(); });
    await tv.page.locator('[data-view="home"] [data-section]').first().waitFor();
    assert.equal(sectionParams(tv, "large", "1344"), undefined, "a remembered medium size is not a numeric step up to large");
    heldNamedArtwork.release();
    await tv.eventually(async () => sectionParams(tv, "large", "1344")?.get("item_limit") === "20", "named size change refetches with the row cap");
}, catalog => namedArtworkCapabilities(catalog, true), (_settings, tv) => { heldNamedArtwork = tv.fake.hold("/images/capabilities", true); }, { whileReading: true });

let heldImageProbe: { release(): void };
journey("a late artwork probe defers to Card actions and preserves watched invalidation", async (tv, catalog) => {
    const reads = tv.fake.requests.filter(request => request.path.startsWith("/home/sections")).length;
    await tv.down(13); await tv.jump(650); await tv.up(13);
    const panel = tv.page.getByRole("menu");
    await panel.getByRole("menuitem", { name: "Mark as Watched", exact: true }).waitFor();
    const capability = tv.page.waitForResponse(reply => new URL(reply.url()).pathname === "/api/v2/images/capabilities");
    heldImageProbe.release();
    assert.equal(await (await capability).finished(), null);
    await tv.eventually(() => tv.page.evaluate(() => window.browseHarness.hasImageCapabilityCache()), "image probe applied during Card actions");
    await tv.page.clock.runFor(0);
    assert.equal(tv.fake.requests.filter(request => request.path.startsWith("/home/sections")).length, reads, "artwork waits for Card actions to close");
    catalog.removed.add("movie:m0004");
    await panel.getByRole("menuitem", { name: "Mark as Watched", exact: true }).click();
    await tv.eventually(async () => !(await homeTitles(tv)).includes("movie:m0004"), "watched membership refresh retained");
    // Closing resumes the deferred reload; the landed change then rereads, as HomeViewModel never applies a read begun before it.
    await tv.eventually(async () => tv.fake.requests.filter(request => request.path.startsWith("/home/sections")).length === reads + 2, "reread after the change");
    for (const request of tv.fake.requests.filter(request => request.path.startsWith("/home/sections")).slice(reads)) assert.equal(request.path, "/home/sections?image_size=medium&logo_width=880&backdrop_width=1344&poster_width=286");
}, catalog => {
    imageCapabilities(catalog, true);
    const details = new FakeDetails();
    const route = catalog.route.bind(catalog);
    catalog.route = (method, path, profile, body) => /^\/(watched|favorites|watchlist|capabilities\/personal-lists|catalog\/items)/.test(path)
        ? details.route(method, path, profile, body) : route(method, path, profile, body);
}, (_settings, tv) => { heldImageProbe = tv.fake.hold("/images/capabilities", true); });

journey("a failed artwork upgrade retains usable Home without retrying", async tv => {
    const titles = await homeTitles(tv);
    const focus = await tv.focused();
    const upgraded = tv.page.waitForResponse(reply => new URL(reply.url()).pathname === "/api/v2/home/sections" && new URL(reply.url()).searchParams.has("backdrop_width"));
    heldImageProbe.release();
    assert.equal(await (await upgraded).finished(), null);
    await tv.page.clock.runFor(0);
    assert.equal(await tv.page.getByRole("alert").count(), 0);
    assert.deepEqual(await homeTitles(tv), titles);
    assert.equal(await tv.focused(), focus);
    await tv.page.keyboard.press("ArrowRight"); await tv.jump(200);
    assert.equal(tv.fake.requests.filter(request => request.path.startsWith("/home/sections")).length, 2);
}, catalog => {
    imageCapabilities(catalog, true);
    const read = catalog.route.bind(catalog);
    catalog.route = (method, path, profile, body) => path.startsWith("/home/sections") && path.includes("backdrop_width")
        ? problem(422, "validation_failed", "Artwork refresh failed") : read(method, path, profile, body);
}, (_settings, tv) => { heldImageProbe = tv.fake.hold("/images/capabilities", true); });

journey("an artwork upgrade preserves hidden libraries without rereading preferences", async tv => {
    const libraries = tv.fake.requests.filter(request => request.path === "/user/libraries").length;
    const hidden = tv.fake.requests.filter(request => request.path.includes("ui.disabled_library_ids")).length;
    const upgraded = tv.page.waitForResponse(reply => new URL(reply.url()).pathname === "/api/v2/home/sections" && new URL(reply.url()).searchParams.has("backdrop_width"));
    heldImageProbe.release();
    assert.equal(await (await upgraded).finished(), null);
    await tv.page.clock.runFor(0);
    assert.equal(tv.fake.requests.filter(request => request.path === "/user/libraries").length, libraries);
    assert.equal(tv.fake.requests.filter(request => request.path.includes("ui.disabled_library_ids")).length, hidden);
    await tv.page.locator('[data-focus="movies"]').focus();
    await tv.page.keyboard.press("ArrowDown");
    assert.equal(await tv.page.getByRole("button", { name: "Archive", exact: true }).count(), 0);
}, catalog => imageCapabilities(catalog, true), (settings, tv) => {
    settings.profile().set(HIDDEN_KEY, [15]);
    heldImageProbe = tv.fake.hold("/images/capabilities", true);
});

let heldHomeDetail: { release(): void };
journey("an artwork upgrade preserves in-flight Home metadata reads", async tv => {
    await tv.jump(150);
    await tv.eventually(async () => detailReads(tv).includes("movie:m0004"), "held Home detail started");
    const before = detailReads(tv).filter(id => id === "movie:m0004").length;
    const upgraded = tv.page.waitForResponse(reply => new URL(reply.url()).pathname === "/api/v2/home/sections" && new URL(reply.url()).searchParams.has("backdrop_width"));
    heldImageProbe.release();
    assert.equal(await (await upgraded).finished(), null);
    await tv.page.clock.runFor(0);
    assert.equal(detailReads(tv).filter(id => id === "movie:m0004").length, before);
    heldHomeDetail.release();
    await detailsRead(tv);
    assert.equal(detailReads(tv).filter(id => id === "movie:m0004").length, before);
}, catalog => imageCapabilities(catalog, true), (_settings, tv) => {
    heldImageProbe = tv.fake.hold("/images/capabilities", true);
    heldHomeDetail = tv.fake.hold("/catalog/items/movie%3Am0004", true);
}, { whileReading: true });

journey("fresh slot sizing upgrades incomplete remembered Home artwork", async (tv, catalog) => {
    const cached = tv.page.waitForResponse(reply => new URL(reply.url()).pathname === "/api/v2/images/capabilities");
    heldImageProbe.release();
    assert.equal(await (await cached).finished(), null);
    await tv.eventually(() => tv.page.evaluate(() => window.browseHarness.hasImageCapabilityCache()), "one-size capability cached");
    await tv.eventually(async () => tv.fake.requests.filter(request => request.path === "/home/sections?image_size=large").length === 1, "one-size upgrade completed");
    await detailsRead(tv);
    imageCapabilities(catalog, true);
    heldImageProbe = tv.fake.hold("/images/capabilities", true);
    await tv.page.evaluate(() => { window.browseHarness.destroy(); window.browseHarness.mount(); });
    await tv.page.locator('[data-view="home"] [data-section]').first().waitFor();
    const focus = await tv.focused();
    heldImageProbe.release();
    await tv.eventually(async () => tv.fake.requests.some(request => request.path === "/home/sections?image_size=medium&logo_width=880&backdrop_width=1344&poster_width=286"), "remembered artwork upgraded");
    assert.equal(await tv.focused(), focus);
}, catalog => imageCapabilities(catalog, false), (_settings, tv) => { heldImageProbe = tv.fake.hold("/images/capabilities", true); });

journey("a pending optional image probe cannot block cold Home", async tv => {
    const titles = await homeTitles(tv);
    assert.equal(tv.fake.requests.filter(request => request.path.startsWith("/home/sections")).length, 1);
    assert.equal(tv.fake.requests.find(request => request.path.startsWith("/home/sections"))?.path, "/home/sections?image_size=large");
    await tv.page.locator('[data-section="recent/12"] [data-focus="movie:m0012"]').focus();
    await tv.jump(200);
    const focus = await tv.focused();
    assert.equal(focus, "movie:m0012");
    // The rest timer starts the read in the page. jump() returns before that fetch is logged.
    await tv.eventually(async () => detailReads(tv).includes("movie:m0012"), "rested card detail started");
    const metadataReads = detailReads(tv).length;
    const upgraded = tv.page.waitForResponse(response => new URL(response.url()).pathname === "/api/v2/home/sections" && new URL(response.url()).searchParams.get("backdrop_width") === "1344");
    assert.equal(await tv.page.evaluate(() => window.browseHarness.hasImageCapabilityCache()), false);
    heldImageProbe.release();
    assert.equal(await (await upgraded).finished(), null);
    await tv.eventually(() => tv.page.evaluate(() => window.browseHarness.hasImageCapabilityCache()), "image capability cached");
    assert.equal(await tv.focused(), focus);
    await tv.eventually(async () => tv.fake.requests.filter(request => request.path.startsWith("/home/sections")).length === 2, "cold artwork upgraded");
    assert.equal(tv.fake.requests.filter(request => request.path.startsWith("/home/sections"))[1]?.path, "/home/sections?image_size=medium&logo_width=880&backdrop_width=1344&poster_width=286");
    await tv.eventually(async () => (await tv.page.locator('.skyline-marquee-art:not(.skyline-outgoing) .skyline-backdrop').getAttribute("src"))?.includes("width=1344") === true, "upgraded artwork displayed");
    assert.deepEqual(await homeTitles(tv), titles, "artwork changes cannot replace content or metadata");
    assert.equal(await tv.focused(), focus);
    assert.equal(detailReads(tv).length, metadataReads, "artwork refresh reuses completed metadata");
    const reads = tv.fake.requests.length;
    await tv.page.keyboard.press("ArrowRight"); await tv.jump(200);
    const rested = await tv.focused();
    assert.equal(tv.fake.requests.filter(request => request.path.startsWith("/home/sections")).length, 2, "focus does not reload Home");
    assert.ok(rested !== null && rested !== focus);
    await tv.eventually(async () => detailReads(tv).filter(id => id === rested).length === 1, "resting reads the newly focused title once");
    assert.equal(detailReads(tv).filter(id => id === rested).length, 1, "resting reads the newly focused title once");
    assert.equal(tv.fake.requests.length, reads + 1, "that detail read is the only new request");
}, catalog => {
    imageCapabilities(catalog, true);
    const read = catalog.route.bind(catalog);
    catalog.route = (method, path, profile, body) => {
        const reply = read(method, path, profile, body);
        if (!path.startsWith("/home/sections") || reply?.status !== 200) return reply;
        const width = new URL(path, "https://fake.invalid").searchParams.get("backdrop_width") ?? "300";
        const data = reply.body as { sections: { items: Record<string, unknown>[] }[] };
        return { ...reply, body: { ...data, sections: data.sections.map(row => ({ ...row, items: row.items.map(card => ({ ...card, ...(width === "300" ? {} : { title: "Changed during artwork read" }), backdrop_url: `/art/m0004.svg?width=${width}` })) })) } };
    };
}, (_settings, tv) => {
    heldImageProbe = tv.fake.hold("/images/capabilities", true);
});

for (const answer of ["failed", "non-improving"] as const) {
    journey(`a ${answer} image probe leaves cold Home intact`, async tv => {
        const focus = await tv.focused();
        const response = tv.page.waitForResponse(reply => new URL(reply.url()).pathname === "/api/v2/images/capabilities");
        heldImageProbe.release();
        assert.equal(await (await response).finished(), null);
        await tv.page.clock.runFor(0);
        assert.equal(await tv.focused(), focus);
        assert.equal(tv.fake.requests.filter(request => request.path.startsWith("/home/sections")).length, 1);
        assert.equal(await tv.page.getByRole("alert").count(), 0);
    }, catalog => {
        imageCapabilities(catalog, true);
        const read = catalog.route.bind(catalog);
        catalog.route = (method, path, profile, body) => {
            const reply = read(method, path, profile, body);
            if (path !== "/images/capabilities") return reply;
            return answer === "failed" ? problem(422, "validation_failed", "Image capability unavailable") : {
                status: 200, body: { ...(reply?.body as Record<string, unknown>), state: "unavailable" },
            };
        };
    }, (_settings, tv) => { heldImageProbe = tv.fake.hold("/images/capabilities", true); });
}

journey("a late image answer waits for Home return without replacing Details", async tv => {
    const focus = await tv.focused();
    await tv.page.keyboard.press("Enter");
    await tv.page.locator('[data-view="item:movie:m0004"]').waitFor();
    const ready = tv.page.waitForResponse(reply => new URL(reply.url()).pathname === "/api/v2/images/capabilities");
    heldImageProbe.release();
    assert.equal(await (await ready).finished(), null);
    await tv.eventually(() => tv.page.evaluate(() => window.browseHarness.hasImageCapabilityCache()), "capability cached while in Details");
    assert.equal(await tv.page.locator('[data-view="item:movie:m0004"]').count(), 1);
    assert.equal(tv.fake.requests.filter(request => request.path.startsWith("/home/sections")).length, 1);
    const upgraded = tv.page.waitForResponse(reply => new URL(reply.url()).pathname === "/api/v2/home/sections" && new URL(reply.url()).searchParams.has("backdrop_width"));
    await tv.remote(10009);
    assert.equal(await (await upgraded).finished(), null);
    await tv.page.clock.runFor(0);
    assert.equal(await tv.focused(), focus);
    assert.equal(tv.fake.requests.filter(request => request.path.startsWith("/home/sections")).length, 2);
}, catalog => imageCapabilities(catalog, true), (_settings, tv) => { heldImageProbe = tv.fake.hold("/images/capabilities", true); });

for (const [server, setup, expected] of [
    ["takes per-slot widths", (catalog: FakeHome) => imageCapabilities(catalog, true), "/home/sections?image_size=medium&logo_width=880&backdrop_width=1344&poster_width=286"],
    ["takes one size only", (catalog: FakeHome) => imageCapabilities(catalog, false), "/home/sections?image_size=large"],
    ["has no image capability", () => undefined, "/home/sections?image_size=large"],
] as const) {
    journey(`Home asks for title logos at the marquee's width only when the server ${server}`, async tv => {
        assert.equal(tv.fake.requests.filter(request => request.path === "/images/capabilities").length, 1, "one probe per Home session");
        if (server === "has no image capability") {
            assert.deepEqual(tv.fake.requests.filter(request => request.path.startsWith("/home/sections")).map(request => request.path), ["/home/sections?image_size=large"]);
            return;
        }
        const initial = server === "takes per-slot widths" ? ["/home/sections?image_size=large", expected] : [expected];
        await tv.eventually(async () => tv.fake.requests.filter(request => request.path.startsWith("/home/sections")).length === initial.length, "cold Home sizing settled");
        await tv.eventually(() => tv.page.evaluate(() => window.browseHarness.hasImageCapabilityCache()), "capability cached for next mount");
        const held = tv.fake.hold("/images/capabilities", true);
        await tv.page.evaluate(() => { window.browseHarness.destroy(); window.browseHarness.mount(); });
        await tv.page.locator('[data-view="home"] [data-section]').first().waitFor();
        // The remounted Home can paint its cached rows before its own read goes out; wait for that read, then check its sizing.
        await tv.eventually(async () => tv.fake.requests.filter(request => request.path.startsWith("/home/sections")).length > initial.length, "the remounted Home reads its rows");
        assert.deepEqual(tv.fake.requests.filter(request => request.path.startsWith("/home/sections")).map(request => request.path), [...initial, expected], "cached sizing applies even while the refresh probe is pending");
        held.release();
    }, setup);
}

journey("card quick-actions abandon a pending Home turn and refresh the committed page with nearby focus", async (tv, catalog) => {
    const details = new FakeDetails();
    const route = catalog.route.bind(catalog);
    catalog.route = (method, path, profile, body) => /^\/(watched|favorites|watchlist|capabilities\/personal-lists|catalog\/items)/.test(path)
        ? details.route(method, path, profile, body) : route(method, path, profile, body);
    await tv.page.locator('[data-focus="expand:recent/12"]').click();
    await tv.page.locator('.browse .browse-grid .browse-card').first().waitFor();
    const pending = tv.fake.hold("/catalog/query", true);
    await tv.page.locator('.section-catalog-grid .browse-card').last().evaluate(node => node.scrollIntoView({ block: "end" }));
    await tv.eventually(async () => catalog.queries.length === 2, "pending append");
    await tv.page.locator('.browse [data-focus="movie:m0030"]').focus();
    await tv.down(13); await tv.jump(650); await tv.up(13);
    catalog.removed.add("movie:m0030");
    await tv.page.getByRole("menu").getByRole("menuitem", { name: "Mark as Watched", exact: true }).click();
    await tv.eventually(async () => await tv.focused() === "movie:m0031", "nearby Home page focus");
    assert.equal(catalog.queries.slice(-1)[0]?.cursor, undefined);
    pending.release(); await tv.jump(0);
    assert.equal(await tv.focused(), "movie:m0031");
    assert.equal(await tv.page.locator('.section-catalog-grid [data-focus="movie:m0030"]').count(), 0);
});

journey("Home Explore all appends unique cards and restores origin focus and scroll", async (tv, catalog) => {
    const expand = tv.page.locator('[data-section="recent/12"] [data-focus="expand:recent/12"]');
    assert.equal(await expand.count(), 1, "Home exposes row expansion");
    await expand.focus();
    await tv.page.keyboard.press("ArrowLeft");
    const card = await tv.focused();
    await tv.page.keyboard.press("ArrowRight");
    await tv.jump(300);
    const origin = await tv.page.locator('.skyline-content').evaluate(node => node.scrollTop);
    const rowLeft = await tv.page.locator('[data-section="recent/12"] .browse-row').evaluate(node => node.scrollLeft);
    await tv.page.keyboard.press("Enter");
    await tv.page.locator('[data-view="homeSection:recent/12"] .browse-card').first().waitFor();
    assert.equal(await tv.page.locator('.browse .browse-card').count(), 60);
    assert.deepEqual(catalog.queries[0], { source: "section", scope: "home", section_id: "recent/12", limit: 60 });
    await tv.page.locator('.section-catalog-grid .browse-card').last().evaluate(node => node.scrollIntoView({ block: "end" }));
    await tv.eventually(async () => await tv.page.locator('.section-catalog-grid .browse-card').count() === 70, "append without repeated cards");
    assert.equal(catalog.queries[1]?.cursor, "opaque:/+second==");
    assert.equal(await tv.page.locator('.browse-card').first().getAttribute("data-focus"), "movie:m0001");
    const requests = tv.fake.requests.length;
    await tv.page.keyboard.press("ArrowUp");
    await tv.page.keyboard.press("ArrowRight");
    assert.equal(tv.fake.requests.length, requests);
    await tv.remote(10009);
    assert.equal(await tv.focused(), "expand:recent/12");
    assert.equal(await tv.page.locator('.skyline-content').evaluate(node => node.scrollTop), origin);
    assert.equal(await tv.page.locator('[data-section="recent/12"] .browse-row').evaluate(node => node.scrollLeft), rowLeft);
    await tv.page.keyboard.press("ArrowLeft");
    assert.equal(await tv.focused(), card);
    const query = tv.fake.requests.find(request => request.path.startsWith("/catalog/query"));
    assert.equal(query?.headers["x-profile-id"], "p-owner");
    assert.match(query?.headers.authorization ?? "", /^Bearer /);
});

journey("section append finishes revealing the focused card when its response interrupts scrolling", async tv => {
    await pauseTvClock(tv);
    await tv.page.emulateMedia({ reducedMotion: "no-preference" });
    await tv.page.locator('[data-focus="expand:recent/12"]').click();
    await tv.page.locator(".section-catalog-grid .browse-card").first().waitFor();
    for (let row = 0; row < 9; row++) await tv.page.keyboard.press("ArrowDown");
    await tv.page.clock.runFor(120);
    await tv.eventually(async () => await tv.page.locator(".section-catalog-grid .browse-card").count() === 70, "append during reveal");
    await tv.page.clock.runFor(500);
    assert.equal(await tv.focused(), "movie:m0055");
    assert.equal(await tv.page.locator(".section-catalog-grid .browse-card:focus").evaluate(node => {
        const card = node.getBoundingClientRect(), pane = node.closest(".browse")?.getBoundingClientRect();
        return pane !== undefined && card.top >= pane.top + 12 && card.bottom <= pane.bottom - 32;
    }), true);
});

journey("expanded rows retain depth, focus and scrolling through Details without a query", async (tv, catalog) => {
    await tv.page.locator('[data-focus="expand:recent/12"]').click();
    await tv.page.locator('.section-catalog-grid .browse-card').first().waitFor();
    await tv.page.locator('.section-catalog-grid .browse-card').last().evaluate(node => node.scrollIntoView({ block: "end" }));
    await tv.eventually(async () => await tv.page.locator('.section-catalog-grid .browse-card').count() === 70, "loaded depth");
    await tv.page.locator('.section-catalog-grid [data-focus="movie:m0065"]').focus();
    await tv.jump(300);
    const top = await tv.page.locator(".browse").evaluate(node => node.scrollTop);
    const queries = catalog.queries.length;
    await tv.page.keyboard.press("Enter");
    await tv.page.locator('[data-view="item:movie:m0065"]').waitFor();
    await tv.remote(10009);
    assert.equal(await tv.focused(), "movie:m0065");
    assert.equal(await tv.page.locator('.section-catalog-grid .browse-card').count(), 70);
    assert.equal(await tv.page.locator(".browse").evaluate(node => node.scrollTop), top);
    assert.equal(catalog.queries.length, queries);
});

journey("Home playback return discards an abandoned expanded-row page turn", async (tv, catalog) => {
    await tv.page.locator('[data-focus="expand:recent/12"]').click();
    await tv.page.locator('[data-view="homeSection:recent/12"] .browse-card').first().waitFor();
    const held = tv.fake.hold("/catalog/query", true);
    await tv.page.locator('.section-catalog-grid .browse-card').last().evaluate(node => node.scrollIntoView({ block: "end" }));
    await tv.eventually(async () => catalog.queries.length === 2, "pending second page");
    await tv.page.locator('.browse [data-focus="movie:m0001"]').focus();
    await tv.page.keyboard.press("Enter");
    await tv.page.locator('[data-view="item:movie:m0001"]').waitFor();
    await tv.page.locator('.browse [data-focus="play"]').click();
    await tv.eventually(async () => await tv.page.evaluate(() => window.browseHarness.plays.length) === 1, "playback handoff");
    await tv.page.evaluate(() => window.browseHarness.resume());
    await tv.page.locator('.browse [data-focus="play"]').waitFor();
    const refresh = tv.fake.hold("/catalog/query", true);
    await tv.remote(10009);
    await tv.eventually(async () => catalog.queries.length === 3, "held return refresh");
    const cached = await tv.page.locator('.browse [data-focus="movie:m0001"]').elementHandle();
    assert.ok(cached);
    held.release();
    refresh.release();
    await tv.eventually(async () => await cached.evaluate(node => !node.isConnected), "expanded-row refresh rendered");
    assert.equal(await tv.page.locator('.section-catalog-grid .browse-card').count(), 60);
    assert.equal(await tv.focused(), "movie:m0001");
    assert.equal(catalog.queries[catalog.queries.length - 1]?.cursor, undefined, "return refreshes the committed page");
    assert.equal(await tv.page.evaluate(() => window.browseHarness.plays.length), 1);
});

journey("Home expansion restarts an invalid cursor and keeps remote Back reachable", async (tv, catalog) => {
    const expand = tv.page.locator('[data-focus="expand:recent/12"]');
    assert.equal(await expand.count(), 1, "Home exposes row expansion");
    await expand.click();
    await tv.page.locator('[data-view="homeSection:recent/12"] .browse-card').first().waitFor();
    // Fail before dispatching the scoped fake's next reply.
    let invalid = true;
    await tv.page.route("**/api/v2/catalog/query?*", async route => {
        if (invalid) { invalid = false; await route.fulfill({ status: 400, contentType: "application/problem+json", json: problem(400, "invalid_cursor", "Invalid cursor").body }); }
        else await route.fallback();
    });
    await tv.page.locator('.section-catalog-grid .browse-card').last().evaluate(node => node.scrollIntoView({ block: "end" }));
    await tv.eventually(async () => catalog.queries.length >= 2, "fresh sequence after invalid cursor");
    assert.equal(catalog.queries[1]?.cursor, undefined);
    assert.equal(await tv.page.getByRole("alert").count(), 0);
    await tv.remote(10009);
    assert.equal(await tv.focused(), "expand:recent/12");
});

for (const [id, activation, position] of [["movie:m0001", "MediaPlay", 321.5], ["episode:s1e12", "MediaPlayPause", 1195]] as const) {
    journey(`Continue ${id} resolves authorised chosen version once (${activation})`, async (tv, catalog) => {
        catalog.progress.set(id, position);
        const item = tv.page.locator(`[data-section="resume/opaque"] [data-focus="${id}"]`);
        const held = tv.fake.hold(`/catalog/items/${encodeURIComponent(id)}`, true);
        await item.focus();
        await tv.remote(activation === "MediaPlay" ? 415 : 10252);
        await tv.eventually(async () => tv.fake.requests.some(request => request.path.split("?")[0] === `/catalog/items/${encodeURIComponent(id)}`), "authorised detail resolution");
        assert.equal(await tv.page.locator('[data-view^="item:"]').count(), 0, "Details never flashes");
        assert.equal(await tv.page.evaluate(() => window.browseHarness.plays.length), 0);
        held.release();
        await tv.eventually(async () => await tv.page.evaluate(() => window.browseHarness.plays.length) === 1, "one player handoff");
        assert.deepEqual(await tv.page.evaluate(() => window.browseHarness.plays[0]), { contentId: id, fileId: "chosen", title: id === "movie:m0001" ? "Movie 0001" : "Harbor Lights chapter 1.2", startSeconds: position === 1195 ? 0 : position, ...(id === "episode:s1e12" ? { episode: true, seriesTitle: "Harbor Lights", seasonNumber: 1, episodeNumber: 2, subtitle: { kind: "auto" } } : {}) });
        await tv.page.keyboard.press("MediaPlayPause");
        await tv.jump(30000);
        assert.equal(await tv.page.evaluate(() => window.browseHarness.plays.length), 1);
        const request = tv.fake.requests.find(request => request.path.split("?")[0] === `/catalog/items/${encodeURIComponent(id)}`);
        assert.equal(request?.headers["x-profile-id"], "p-owner");
        await tv.page.evaluate(() => window.browseHarness.resume());
        await tv.page.locator('[data-view="home"]').waitFor();
        assert.equal(await tv.focused(), id);
        assert.equal(await tv.page.evaluate(() => window.browseHarness.plays.length), 1, "returning never replays");
    });
}

journey("Continue ranks versions with the stored Resolution cap", async (tv, catalog) => {
    const body = catalog.route("GET", "/catalog/items/movie%3Am0001", "p-owner")?.body as Record<string, unknown>;
    await tv.page.route("**/api/v2/catalog/items/movie%3Am0001?**", route => route.fulfill({ json: { ...body, versions: [{ file_id: "uhd", duration: 9000, resolution: "2160p" }, { file_id: "hd", duration: 9000, resolution: "1080p" }], duration_seconds: 9000, user_data: { played: false, position_seconds: 321.5 } } }));
    await tv.page.locator('[data-section="resume/opaque"] [data-focus="movie:m0001"]').focus();
    await tv.remote(415);
    await tv.eventually(async () => await tv.page.evaluate(() => window.browseHarness.plays.length) === 1, "one player handoff");
    assert.equal(await tv.page.evaluate(() => window.browseHarness.plays[0]?.fileId), "hd");
}, undefined, settings => settings.profile().set(QUALITY_KEY, "1080p"));

const QUALITY_READ = "/settings/values/effective?keys=playback.preferred_quality";

async function routeRankedContinue(tv: Tv, catalog: FakeHome): Promise<void> {
    const body = catalog.route("GET", "/catalog/items/movie%3Am0001", "p-owner")?.body as Record<string, unknown>;
    await tv.page.route("**/api/v2/catalog/items/movie%3Am0001?**", route => route.fulfill({ json: { ...body, versions: [{ file_id: "uhd", duration: 9000, resolution: "2160p" }, { file_id: "hd", duration: 9000, resolution: "1080p" }], duration_seconds: 9000, user_data: { played: false, position_seconds: 321.5 } } }));
    await tv.page.locator('[data-section="resume/opaque"] [data-focus="movie:m0001"]').focus();
}

journey("Continue retries a failed Resolution cap read and plays the capped version", async (tv, catalog) => {
    await routeRankedContinue(tv, catalog);
    await tv.remote(415);
    await tv.eventually(async () => await tv.page.evaluate(() => window.browseHarness.plays.length) === 1, "one player handoff");
    assert.equal(await tv.page.evaluate(() => window.browseHarness.plays[0]?.fileId), "hd");
    assert.equal(tv.fake.requests.filter(request => request.path === QUALITY_READ).length, 2, "the failed first read was retried");
}, undefined, settings => settings.profile().set(QUALITY_KEY, "1080p"), { beforeMount: tv => tv.fake.script(QUALITY_READ, problem(422, "validation_failed", "Unavailable")) });

let heldQuality: { release(): void };
journey("Continue waits for a Resolution cap read that is still out and plays the capped version", async (tv, catalog) => {
    await routeRankedContinue(tv, catalog);
    await tv.remote(415);
    await tv.jump(1000);
    assert.equal(await tv.page.evaluate(() => window.browseHarness.plays.length), 0, "Play waits for the cap");
    heldQuality.release();
    await tv.eventually(async () => await tv.page.evaluate(() => window.browseHarness.plays.length) === 1, "one player handoff");
    assert.equal(await tv.page.evaluate(() => window.browseHarness.plays[0]?.fileId), "hd");
}, undefined, settings => settings.profile().set(QUALITY_KEY, "1080p"), { beforeMount: tv => { heldQuality = tv.fake.hold(QUALITY_READ, true); } });

for (const mode of ["missing", "restricted", "unreadable", "mismatch"] as const) {
    journey(`Continue ${mode} leaves Retry and Back without playback`, async (tv, catalog) => {
        catalog.detailMode = mode;
        await tv.page.locator('[data-section="resume/opaque"] [data-focus="movie:m0001"]').focus();
        await tv.page.keyboard.press("MediaPlayPause");
        await tv.page.getByRole("alert").waitFor();
        assert.equal(await tv.page.evaluate(() => window.browseHarness.plays.length), 0);
        assert.equal(await tv.page.locator('[data-view^="item:"]').count(), 0);
        catalog.detailMode = "normal";
        await tv.page.getByRole("button", { name: "Try Again", exact: true }).click();
        await tv.eventually(async () => await tv.page.evaluate(() => window.browseHarness.plays.length) === 1, "explicit retry resolves");
    });
}

for (const cancel of ["Back", "profile", "logout"] as const) {
    journey(`Continue ${cancel} cancels an already processed late answer`, async tv => {
        const held = tv.fake.hold("/catalog/items/movie%3Am0001", true);
        await tv.page.locator('[data-section="resume/opaque"] [data-focus="movie:m0001"]').focus();
        await tv.page.keyboard.press("MediaPlayPause");
        await tv.eventually(async () => tv.fake.requests.some(request => request.path.split("?")[0] === "/catalog/items/movie%3Am0001"), "resolution");
        if (cancel === "Back") await tv.remote(10009);
        else if (cancel === "logout") await tv.page.evaluate(() => window.browseHarness.logout());
        else await tv.page.evaluate(() => window.browseHarness.clearProfile());
        held.release();
        await tv.jump(30000);
        assert.equal(await tv.page.evaluate(() => window.browseHarness.plays.length), 0);
        if (cancel === "Back") { assert.equal(await tv.focused(), "movie:m0001"); assert.equal(await tv.page.locator('[data-view="home"]').count(), 1); }
        else assert.equal(await tv.page.locator('.browse').count(), 0);
    });
}

journey("Continue network failure never sends playback and Retry resolves only on activation", async tv => {
    tv.offline = true;
    await tv.page.locator('[data-section="resume/opaque"] [data-focus="movie:m0001"]').focus();
    await tv.page.keyboard.press("MediaPlayPause");
    await tv.jump(1000);
    await tv.page.getByRole("alert").waitFor();
    assert.equal(await tv.page.evaluate(() => window.browseHarness.plays.length), 0);
    tv.offline = false;
    await tv.jump(30000);
    assert.equal(await tv.page.evaluate(() => window.browseHarness.plays.length), 0);
    await tv.page.getByRole("button", { name: "Try Again", exact: true }).click();
    await tv.eventually(async () => await tv.page.evaluate(() => window.browseHarness.plays.length) === 1, "explicit network retry");
});

journey("expanded Continue keeps episode cards and resumes while ordinary rows still open Details", async tv => {
    await tv.page.locator('[data-focus="expand:resume/opaque"]').click();
    await tv.page.locator('[data-view="homeSection:resume/opaque"] [data-focus="episode:s1e12"]').click();
    await tv.page.locator('[data-view="item:series:s1"]').waitFor();
    assert.equal(await tv.page.evaluate(() => window.browseHarness.plays.length), 0);
    await tv.remote(10009);
    assert.equal(await tv.focused(), "episode:s1e12");
    await tv.page.locator('[data-view="homeSection:resume/opaque"] [data-focus="episode:s1e12"]').click({ button: "right" });
    await tv.page.locator('[data-focus="card-play"]').waitFor();
    await tv.remote(10009);
    await tv.page.locator('[data-view="homeSection:resume/opaque"] [data-focus="episode:s1e12"]').focus();
    await tv.remote(415);
    await tv.eventually(async () => await tv.page.evaluate(() => window.browseHarness.plays.length) === 1, "expanded episode handoff");
    await tv.page.evaluate(() => window.browseHarness.resume());
    await tv.page.locator('[data-view="homeSection:resume/opaque"] .browse-card').first().waitFor();
    assert.equal(await tv.focused(), "episode:s1e12");
    await tv.remote(10009);
    await tv.page.locator('[data-section="because/opaque"] [data-focus="movie:m0005"]').click();
    await tv.page.locator('[data-view="item:movie:m0005"]').waitFor();
    assert.equal(await tv.page.evaluate(() => window.browseHarness.plays.length), 1);
});

journey("an expanded loading row owns focus and Back discards its late answer", async (tv, catalog) => {
    const held = tv.fake.hold("/catalog/query", true);
    const produced = sectionReplyProduced(catalog);
    const cancelled = tv.page.waitForEvent("requestfailed", request => new URL(request.url()).pathname === "/api/v2/catalog/query");
    await tv.page.locator('[data-focus="expand:recent/12"]').click();
    await tv.page.getByRole("status", { name: "Loading Recently Added in Movies", exact: true }).waitFor();
    assert.equal(await tv.focused(), "state");
    await tv.remote(10009);
    await cancelled;
    held.release();
    await produced;
    await tv.page.clock.runFor(0);
    assert.equal(await tv.focused(), "expand:recent/12");
    assert.equal(await tv.page.locator(".section-catalog-grid").count(), 0);
});

journey("a failed section append retains its cards and offers an explicit retry", async tv => {
    await tv.page.locator('[data-focus="expand:recent/12"]').click();
    await tv.page.locator('.section-catalog-grid .browse-card').first().waitFor();
    let fail = true;
    await tv.page.route("**/api/v2/catalog/query?*", async route => {
        if (fail) { fail = false; await route.fulfill({ status: 422, contentType: "application/problem+json", json: problem(422, "validation_failed", "Could not read row").body }); }
        else await route.fallback();
    });
    await tv.page.locator('.section-catalog-grid .browse-card').last().evaluate(node => node.scrollIntoView({ block: "end" }));
    await tv.page.getByRole("alert").waitFor();
    assert.equal(await tv.page.locator('.section-catalog-grid .browse-card').count(), 60);
    const recovered = tv.page.waitForResponse(reply => new URL(reply.url()).pathname === "/api/v2/catalog/query" && reply.ok());
    await tv.page.getByRole("button", { name: "Try again", exact: true }).click();
    assert.equal(await (await recovered).finished(), null);
    assert.deepEqual((await recovered).request().postDataJSON(), { source: "section", scope: "home", section_id: "recent/12", limit: 60 });
    await tv.page.clock.runFor(0);
    await tv.eventually(async () => await tv.page.getByRole("alert").count() === 0 && await tv.page.locator('.section-catalog-grid .browse-card').count() >= 60, "row recovered");
});

journey("a late expanded row answer cannot cross a profile switch", async (tv, catalog) => {
    const held = tv.fake.hold("/catalog/query", true);
    const produced = sectionReplyProduced(catalog);
    const cancelled = tv.page.waitForEvent("requestfailed", request => new URL(request.url()).pathname === "/api/v2/catalog/query");
    await tv.page.locator('[data-focus="expand:recent/12"]').click();
    await tv.page.getByRole("status", { name: "Loading Recently Added in Movies", exact: true }).waitFor();
    await tv.page.evaluate(() => window.browseHarness.clearProfile());
    await cancelled;
    assert.equal(await tv.page.evaluate(() => window.browseHarness.selectProfile("p-kid", "2468")), "verified");
    await tv.page.evaluate(() => window.browseHarness.mount());
    await tv.page.locator('[data-view="home"] [data-section="kids_picks"]').waitFor();
    const focus = await tv.focused();
    held.release();
    await produced;
    await tv.page.clock.runFor(0);
    assert.equal(await tv.focused(), focus);
    assert.equal(await tv.page.locator(".section-catalog-grid").count(), 0);
    assert.equal(await tv.page.locator('[data-section="recent/12"]').count(), 0);
    assert.equal(await tv.page.locator('[data-section="kids_picks"]').count(), 1);
});

journey("Home expansion empty, missing and failed reads retain reachable controls", async (tv, catalog) => {
    const home = catalog.households.get("p-owner");
    assert.ok(home);
    const recent = home.sections.find(row => row.id === "recent/12");
    assert.ok(recent);
    recent.items = [];
    await tv.page.locator('[data-focus="expand:recent/12"]').click();
    await tv.page.getByText("Nothing here yet", { exact: true }).waitFor();
    assert.equal(await tv.focused(), "state");
    await tv.remote(10009);
    home.sections = home.sections.filter(row => row !== recent);
    await tv.page.locator('[data-focus="expand:recent/12"]').click();
    await tv.page.getByText("Row unavailable", { exact: true }).waitFor();
    assert.equal(await tv.focused(), "state");
    await tv.remote(10009);
    assert.equal(await tv.focused(), "expand:recent/12");
});

interface CardBox { id: string; left: number; width: number }

/** Centres of the row's cards, including Explore all, in visual order. */
async function rowBoxes(tv: Tv, section: string): Promise<CardBox[]> {
    return tv.page.locator(`[data-section="${section}"] .browse-card`).evaluateAll(nodes => nodes.map(node => {
        const rect = node.getBoundingClientRect();
        return { id: node.getAttribute("data-focus") ?? "", left: rect.left, width: rect.width };
    }));
}

function nearestBox(boxes: readonly CardBox[], x: number): CardBox {
    const centre = (box: CardBox): number => box.left + box.width / 2;
    return boxes.reduce((best, box) => Math.abs(centre(box) - x) < Math.abs(centre(best) - x) ? box : best);
}

journey("Home Down keeps the column across poster and still rows, including a row already visited", async tv => {
    const stills = await rowBoxes(tv, "recent-tv");
    const posters = await rowBoxes(tv, "recent-movies");
    assert.equal(await tv.focused(), stills[0]?.id);
    await tv.page.keyboard.press("ArrowDown");
    const firstLanding = await tv.focused();
    assert.equal(firstLanding, nearestBox(posters, (stills[0]?.left ?? 0) + (stills[0]?.width ?? 0) / 2).id);
    await tv.page.keyboard.press("ArrowUp");
    assert.equal(await tv.focused(), stills[0]?.id);
    await tv.page.keyboard.press("ArrowRight");
    await tv.page.keyboard.press("ArrowRight");
    const origin = await tv.focused();
    const source = (await rowBoxes(tv, "recent-tv")).find(box => box.id === origin);
    assert.ok(source !== undefined);
    assert.notEqual(origin, stills[0]?.id);
    const posterBoxes = await rowBoxes(tv, "recent-movies");
    await tv.page.keyboard.press("ArrowDown");
    const landed = await tv.focused();
    const column = nearestBox(posterBoxes, source.left + source.width / 2).id;
    assert.equal(landed, column, "Down from a later still lands on the poster nearest that column");
    assert.notEqual(landed, firstLanding, "a poster row visited before does not restore its first card");
    await tv.page.keyboard.press("ArrowRight");
    await tv.page.keyboard.press("ArrowRight");
    const movedId = await tv.focused();
    const moved = (await rowBoxes(tv, "recent-movies")).find(box => box.id === movedId);
    assert.ok(moved !== undefined);
    const stillTargets = await rowBoxes(tv, "recent-tv");
    await tv.page.keyboard.press("ArrowUp");
    assert.equal(await tv.focused(), nearestBox(stillTargets, moved.left + moved.width / 2).id, "Up follows the column rather than the still last focused in that row");
}, catalog => {
    const home = catalog.households.get("p-owner");
    assert.ok(home !== undefined);
    home.sections = [
        { id: "recent-tv", sectionType: "recently_added", title: "Recently Added TV", items: ["episode:s1e11", "episode:s1e12", "episode:s1e13", "episode:s1e21"] },
        { id: "recent-movies", sectionType: "recently_added", title: "Recently Added", items: ["movie:m0008", "movie:m0009", "movie:m0010", "movie:m0011", "movie:m0012", "movie:m0013", "movie:m0014"] },
    ];
});

journey("Down from a landscape card uses that card, and Up from a poster still uses the column", async tv => {
    const stills = await rowBoxes(tv, "resume");
    const posters = await rowBoxes(tv, "recent-movies");
    const posterColumn = posters[1];
    assert.ok(stills[0] !== undefined && posterColumn !== undefined);
    await tv.page.keyboard.press("ArrowDown");
    assert.equal(await tv.focused(), posters[0]?.id, "the first Down from the wide card uses that card");
    await tv.page.keyboard.press("ArrowRight");
    assert.equal(await tv.focused(), posterColumn.id);
    await tv.page.keyboard.press("ArrowUp");
    const focusedWide = await tv.focused();
    const wide = (await rowBoxes(tv, "resume")).find(box => box.id === focusedWide);
    assert.ok(wide !== undefined);
    assert.equal(wide.id, nearestBox(await rowBoxes(tv, "resume"), posterColumn.left + posterColumn.width / 2).id, "Up from a poster lands on the still nearest that column");
    await tv.page.keyboard.press("ArrowDown");
    const landed = await tv.focused();
    assert.equal(landed, nearestBox(posters, wide.left + wide.width / 2).id, "Down from the landscape card uses its own position");
    assert.notEqual(landed, posterColumn.id, "the remembered poster column does not pull the landing sideways");
}, catalog => {
    const home = catalog.households.get("p-owner");
    assert.ok(home !== undefined);
    home.sections = [
        { id: "resume", sectionType: "continue_watching", title: "Continue Watching", items: ["episode:s1e11", "episode:s1e12", "episode:s1e13"] },
        { id: "recent-movies", sectionType: "recently_added", title: "Recently Added", items: ["movie:m0008", "movie:m0009", "movie:m0010", "movie:m0011", "movie:m0012", "movie:m0013", "movie:m0014"] },
    ];
});

function logoSvg(width: number, height: number): string {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect width="${width}" height="${height}" fill="#fff"/></svg>`;
}

/** Painted logo inside the slot. `object-fit: contain` and `object-position: left center`. */
async function paintedLogo(tv: Tv): Promise<{ slotTop: number; slotLeft: number; slotWidth: number; slotHeight: number; paintTop: number; paintLeft: number; paintWidth: number; paintHeight: number; fit: string }> {
    const image = tv.page.locator(".skyline-marquee-layer:not(.skyline-outgoing) img.skyline-logo");
    await image.waitFor();
    return image.evaluate(node => {
        const art = node as HTMLImageElement;
        const box = art.getBoundingClientRect();
        const slot = art.parentElement?.getBoundingClientRect();
        if (slot === undefined) throw new Error("missing logo slot");
        const scale = Math.min(box.width / art.naturalWidth, box.height / art.naturalHeight);
        const paintWidth = art.naturalWidth * scale;
        const paintHeight = art.naturalHeight * scale;
        const position = getComputedStyle(art).objectPosition.trim().split(/\s+/);
        const horizontal = position[0] === "left" || position[0] === "0%" ? 0 : position[0] === "center" || position[0] === "50%" ? 0.5 : position[0] === "right" || position[0] === "100%" ? 1 : Number.NaN;
        const vertical = position[1] === "top" || position[1] === "0%" ? 0 : position[1] === "center" || position[1] === "50%" ? 0.5 : position[1] === "bottom" || position[1] === "100%" ? 1 : Number.NaN;
        return {
            slotTop: slot.top, slotLeft: slot.left, slotWidth: slot.width, slotHeight: slot.height,
            paintLeft: box.left + horizontal * (box.width - paintWidth),
            paintTop: box.top + vertical * (box.height - paintHeight),
            paintWidth, paintHeight, fit: getComputedStyle(art).objectFit,
        };
    });
}

function near(actual: number, expected: number, label: string): void {
    assert.ok(Math.abs(actual - expected) < 0.5, `${label}: ${actual} vs ${expected}`);
}

journey("Down from the top bar lands on the leftmost card", async tv => {
    const posters = () => rowBoxes(tv, "recent-movies");
    const first = (await posters())[0];
    assert.ok(first !== undefined);
    assert.equal(await tv.focused(), first.id);
    await tv.page.keyboard.press("ArrowRight");
    await tv.page.keyboard.press("ArrowRight");
    const remembered = await tv.focused();
    assert.notEqual(remembered, first.id);
    await tv.page.keyboard.press("ArrowUp");
    assert.equal(await tv.focused(), "home");
    await tv.page.keyboard.press("ArrowDown");
    assert.equal(await tv.focused(), first.id, "Down from the bar ignores the card remembered in the row");
    await tv.page.keyboard.press("ArrowDown");
    const next = await rowBoxes(tv, "because-movies");
    assert.equal(await tv.focused(), nearestBox(next, first.left + first.width / 2).id, "the next Down keeps that card's column");
    await tv.page.keyboard.press("ArrowUp");
    await tv.page.keyboard.press("ArrowRight");
    const opened = await tv.focused();
    await tv.page.keyboard.press("Enter");
    await tv.page.locator(`[data-view="item:${opened}"]`).waitFor();
    await tv.remote(10009);
    assert.equal(await tv.focused(), opened, "Back from a pushed page restores the card");
}, catalog => {
    const home = catalog.households.get("p-owner");
    assert.ok(home !== undefined);
    home.sections = [
        { id: "recent-movies", sectionType: "recently_added", title: "Recently Added", items: ["movie:m0008", "movie:m0009", "movie:m0010", "movie:m0011"] },
        { id: "because-movies", sectionType: "because_you_watched", title: "Because you watched", items: ["movie:m0012", "movie:m0013", "movie:m0014", "movie:m0015"] },
    ];
});

journey("Home Highway Patrol aspect art retains Apple's measured slot and painted top", async tv => {
    await tv.page.route("**/art/highway-logo.svg*", route => route.fulfill({ status: 200, contentType: "image/svg+xml", body: logoSvg(650, 102) }));
    await tv.page.locator('[data-section="because/opaque"] [data-focus="movie:m0005"]').focus();
    await tv.jump(300);
    const logo = await paintedLogo(tv);
    near(logo.slotTop, 143, "measured Home slot top");
    near(logo.slotHeight, 200, "fixed Home slot height");
    near(logo.paintTop, 174.3, "measured Home Highway Patrol painted top");
    near(logo.paintWidth, 880, "Home fits wide art to its width");
}, catalog => {
    enrichHome(catalog, { "movie:m0005": { logo_url: "/art/highway-logo.svg", overview: "A two-line hero synopsis that fills the marquee stack the signed comparison measured." } });
    enrichDetails(catalog, { "movie:m0005": { logo_url: "/art/highway-logo.svg" } });
});

journey("Hero title art scales to fit and centres in Apple's home logo slot", async tv => {
    await tv.page.route("**/art/full-logo.svg*", route => route.fulfill({ status: 200, contentType: "image/svg+xml", body: logoSvg(880, 200) }));
    await tv.page.route("**/art/wide-logo.svg*", route => route.fulfill({ status: 200, contentType: "image/svg+xml", body: logoSvg(880, 130) }));
    await tv.page.route("**/art/small-logo.svg*", route => route.fulfill({ status: 200, contentType: "image/svg+xml", body: logoSvg(296, 124) }));
    const show = async (selector: string): Promise<void> => {
        await tv.page.locator(selector).focus();
        await tv.jump(300);
    };
    await show('[data-section="hero/opaque"] [data-focus="movie:m0004"]');
    const full = await paintedLogo(tv);
    await show('[data-section="because/opaque"] [data-focus="movie:m0005"]');
    const wide = await paintedLogo(tv);
    await show('[data-section="for/you"] [data-focus="movie:m0007"]');
    const small = await paintedLogo(tv);
    const homeMarquee = await tv.page.locator(".browse > .skyline-marquee").evaluate(node => {
        const rect = node.getBoundingClientRect();
        return [rect.x, rect.y, rect.width, rect.height];
    });
    assert.equal(full.slotHeight, 200, "Apple SiloTheme.Skyline.marqueeLogoMaxHeightHome");
    assert.equal(wide.slotHeight, 200);
    assert.equal(full.slotWidth, 880, "Apple SiloTheme.Skyline.marqueeLogoMaxWidth");
    assert.equal(wide.fit, "contain", "Apple titleSlot uses aspectRatio contentMode fit");
    // Replaced assertions that encoded the old pin: wide.imageHeight < 200, wide.imageTop === full.imageTop,
    // and wide.imageTop === wide.slotTop. Those measured the image element pinned to the top of the slot.
    // Replaced the measured slot top of 146. TVFocusMarquee's 27pt stack rows put the slot at y143.
    near(full.slotTop, 143, "the home logo slot uses the marquee stack");
    near(wide.paintHeight, 130, "wide art keeps its aspect inside the slot");
    near(wide.paintTop, wide.slotTop + (200 - 130) / 2, "short art is vertically centred in the 200px slot");
    near(wide.paintTop, 143 + 35, "centred wide art follows the slot");
    near(wide.paintLeft, wide.slotLeft, "fitted art stays on the leading edge");
    near(wide.slotTop, full.slotTop, "the slot stays full height, so short art does not drop the block");
    near(small.paintHeight, 200, "small art scales up to the home slot height");
    near(small.paintWidth, 296 * 200 / 124, "small art scales up with its aspect");
    near(small.paintLeft, small.slotLeft, "upscaled art stays on the leading edge");
    assert.deepEqual(homeMarquee, [88, 256, 880, 280]);

    await tv.page.locator('[data-focus="movies"]').click();
    await tv.page.locator('[data-view="library:12"] .browse-card').first().focus();
    await tv.jump(300);
    const library = await paintedLogo(tv);
    const libraryMarquee = await tv.page.locator(".browse > .skyline-marquee").evaluate(node => {
        const rect = node.getBoundingClientRect();
        return [rect.x, rect.y, rect.width, rect.height];
    });
    assert.equal(await tv.page.locator(".browse").evaluate(node => node.classList.contains("skyline-home")), true, "library Recommended uses the shared home scene");
    assert.equal(library.slotHeight, 200, "library Recommended uses the home logo slot, not the unused 150px library scale");
    near(library.paintTop, library.slotTop + (200 - 130) / 2, "library art is centred in the same slot");
    assert.deepEqual(libraryMarquee, homeMarquee, "TVSkylineSectionFeed uses the home marquee on library Recommended");

    await tv.page.locator('[data-focus="for_you"]').click();
    await tv.page.locator('[data-view="for_you"] .browse-card').first().focus();
    await tv.jump(300);
    const forYou = await paintedLogo(tv);
    assert.equal(forYou.slotHeight, 200, "For You uses the home logo slot");
    near(forYou.paintHeight, 200, "For You scales small art up to the slot");
    near(forYou.paintWidth, 296 * 200 / 124, "For You keeps the small art's aspect");

    await tv.page.keyboard.press("Enter");
    await tv.page.locator(".details-logo").waitFor();
    const details = await tv.page.locator(".details-logo").evaluate(node => {
        const art = node.getBoundingClientRect();
        const slot = node.parentElement?.getBoundingClientRect();
        return { art: art.bottom, slot: slot?.bottom, height: art.height };
    });
    assert.equal(details.art, details.slot, "Details title art stays at the bottom of its 160px heading");
    assert.ok(details.height < 180);
}, catalog => {
    const overview = "A two-line hero synopsis that fills the marquee stack the signed comparison measured.";
    enrichHome(catalog, {
        "movie:m0004": { logo_url: "/art/full-logo.svg", overview },
        "movie:m0005": { logo_url: "/art/wide-logo.svg", overview },
        "movie:m0007": { logo_url: "/art/small-logo.svg", overview },
    });
    enrichDetails(catalog, { "movie:m0001": { logo_url: "/art/wide-logo.svg" } });
    const route = catalog.route.bind(catalog);
    catalog.route = (method, path, profile, body) => {
        const pathname = new URL(path, "https://fake.invalid").pathname;
        if (pathname === "/recommendations/discover") {
            return { status: 200, body: { items: [{ type: "popular", title: "For You", kind: "popular", items: [{ content_id: "movie:m0001", type: "movie", title: "Movie 0001", logo_url: "/art/small-logo.svg" }] }] } };
        }
        const reply = route(method, path, profile, body);
        if (reply?.status !== 200 || !/^\/library\/[^/]+\/sections$/.test(pathname)) return reply;
        const data = reply.body as { sections: { items: Record<string, unknown>[] }[] };
        return { ...reply, body: { ...data, sections: data.sections.map((row, rowIndex) => rowIndex > 0 ? row : { ...row, items: row.items.map((item, index) => index === 0 ? { ...item, logo_url: "/art/wide-logo.svg" } : item) }) } };
    };
});

let heldDetailRead: { release(): void } | undefined;
journey("Home hero waits on detail backdrop before falling back to a framed poster cover at Apple's geometry", async tv => {
    try {
        // movie:m0004 has a section backdrop initially; m0005 has none in section payload so its hero waits until detail answers.
        await tv.page.locator('[data-section="recent/12"] [data-focus="movie:m0002"]').focus();
        await tv.eventually(async () => (await tv.page.locator(".skyline-title").first().innerText()) === "Movie 0002", "focused m0002");
        await tv.jump(200);
        // No flash of poster cover while the held detail read for movie:m0002 is in flight.
        assert.equal(await tv.page.locator(".skyline-marquee-art:not(.skyline-outgoing) .skyline-hero-cover").count(), 0);
        assert.equal(await tv.page.locator(".skyline-marquee-art:not(.skyline-outgoing) .skyline-backdrop").count(), 0);

        heldDetailRead?.release();
        heldDetailRead = undefined;
        await tv.eventually(async () => /\/art\/detail-m2\.svg$/.test(await tv.page.locator(".skyline-marquee-art:not(.skyline-outgoing) .skyline-backdrop").getAttribute("src") ?? ""), "detail backdrop shown once loaded");

        // movie:m0005 has neither section backdrop nor detail backdrop -> renders framed cover using poster artwork.
        const before = detailReads(tv).length;
        await tv.page.locator('[data-section="because/opaque"] [data-focus="movie:m0005"]').focus();
        assert.equal(detailReads(tv).length, before, "plain focus move triggers no extra detail read");
        await tv.eventually(async () => await tv.page.locator(".skyline-marquee-art:not(.skyline-outgoing) .skyline-cover-frame").count() === 1, "framed cover renders once detail confirms no backdrop");
        const cover = await tv.page.locator(".skyline-marquee-art:not(.skyline-outgoing) .skyline-cover-frame").evaluate(node => {
            const rect = node.getBoundingClientRect();
            const style = getComputedStyle(node);
            return { top: rect.top, right: rect.right, width: rect.width, height: rect.height, radius: style.borderRadius };
        });
        assert.equal(cover.top, 170);
        assert.ok(Math.abs(cover.right - (1920 - 150)) < 0.5, `cover trailing edge ${cover.right}`);
        assert.ok(Math.abs(cover.width - 380 * 2 / 3) < 0.5, `cover width ${cover.width}`);
        assert.equal(cover.height, 380);
        assert.equal(cover.radius, "14px");
        assert.match(await tv.page.locator(".skyline-marquee-art:not(.skyline-outgoing) .skyline-cover-image").getAttribute("src") ?? "", /\/art\/detail-poster-m5\.svg$/);
        assert.equal(detailReads(tv).slice(before).filter(id => id === "movie:m0005").length, 1, "exactly one detail read after rest/row change");
    } finally { heldDetailRead?.release(); heldDetailRead = undefined; }
}, catalog => {
    enrichHome(catalog, {
        "movie:m0004": { backdrop_url: "/art/bd-m4.svg" },
        "movie:m0002": { backdrop_url: undefined, poster_url: "/art/poster-m2.svg" },
        "movie:m0005": { backdrop_url: undefined, poster_url: "/art/poster-m5.svg", poster_thumbhash: ART_HASH },
    });
    enrichDetails(catalog, {
        "movie:m0002": { backdrop_url: "/art/detail-m2.svg", backdrop_thumbhash: ART_HASH },
        "movie:m0005": { backdrop_url: undefined, poster_url: "/art/detail-poster-m5.svg" },
    });
}, undefined, { beforeMount: tv => {
    heldDetailRead = tv.fake.hold("/catalog/items/movie%3Am0002");
} });

journey("Home collection cards use 16 px caption spacing, centred captions, and frame their poster in the hero", async tv => {
    const card = tv.page.locator('[data-section="franchises"] [data-focus="collection:library:c1"]');
    await card.waitFor();
    const styles = await card.evaluate(node => {
        const title = node.querySelector(".browse-card-title") as HTMLElement;
        const subtitle = node.querySelector(".browse-card-subtitle") as HTMLElement;
        const art = node.querySelector(".browse-art") as HTMLElement;
        return {
            gap: getComputedStyle(node).getPropertyValue("--card-caption-gap").trim(),
            titleMarginTop: parseFloat(getComputedStyle(title).marginTop),
            titleAlign: getComputedStyle(title).textAlign,
            subtitleAlign: getComputedStyle(subtitle).textAlign,
            actualGap: title.getBoundingClientRect().top - art.getBoundingClientRect().bottom,
        };
    });
    assert.equal(styles.gap, "16px");
    assert.equal(styles.titleMarginTop, 16);
    assert.equal(styles.titleAlign, "center");
    assert.equal(styles.subtitleAlign, "center");
    assert.ok(Math.abs(styles.actualGap - 16) < 0.5, `visual gap ${styles.actualGap}`);

    await card.focus();
    await tv.eventually(async () => /\/art\/coll-c1\.svg$/.test(await tv.page.locator(".skyline-marquee-art:not(.skyline-outgoing) .skyline-cover-image").getAttribute("src") ?? ""), "collection without backdrop shows framed cover");
}, catalog => {
    catalog.households.get("p-owner")?.sections.push({
        id: "franchises", sectionType: "collection_posters", title: "Franchises Row", items: [],
        collections: [{ id: "c1", source: "library", title: "Franchises", poster_url: "/art/coll-c1.svg", item_count: 6, library_id: "12" }],
    });
});

journey("failed detail lookup, episode series backfill, audiobook square cover, and RTL cover geometry", async tv => {
    // 1. Episode with neither series_backdrop_url nor card backdrop waits for detail series_backdrop_url.
    await tv.page.locator('[data-section="resume/opaque"] [data-focus="episode:s1e12"]').focus();
    await tv.eventually(async () => /\/art\/ep-series\.svg$/.test(await tv.page.locator(".skyline-marquee-art:not(.skyline-outgoing) .skyline-backdrop").getAttribute("src") ?? ""), "episode resolves detail series backdrop");

    // 2. Movie whose detail request returns 500 falls back to its poster as a framed cover instead of staying blank.
    await tv.page.locator('[data-section="because/opaque"] [data-focus="movie:m0005"]').focus();
    await tv.eventually(async () => await tv.page.locator(".skyline-marquee-art:not(.skyline-outgoing) .skyline-cover-frame").count() === 1, "failed detail read falls back to framed cover");
    assert.match(await tv.page.locator(".skyline-marquee-art:not(.skyline-outgoing) .skyline-cover-image").getAttribute("src") ?? "", /\/art\/m5-poster\.svg$/);

    // 3. Audiobook without backdrop draws a square (380x380) framed cover, and RTL flips it to the left edge without masking .hero-art-missing.
    await tv.page.locator('[data-section="audio/row"] [data-focus="audiobook:ab1"]').focus();
    await tv.eventually(async () => await tv.page.locator('.skyline-marquee-art:not(.skyline-outgoing) .skyline-cover-frame[data-aspect="square"]').count() === 1, "square audiobook cover");
    const squareBox = await tv.page.locator('.skyline-marquee-art:not(.skyline-outgoing) .skyline-cover-frame').evaluate(node => {
        const rect = node.getBoundingClientRect();
        return { width: rect.width, height: rect.height };
    });
    assert.deepEqual(squareBox, { width: 380, height: 380 });

    await tv.page.evaluate(() => { document.documentElement.dir = "rtl"; });
    await tv.page.locator('[data-focus="collection:library:c-missing"]').focus();
    await tv.eventually(async () => await tv.page.locator(".skyline-marquee-art:not(.skyline-outgoing) .skyline-cover-frame .hero-art-missing").count() === 1, "missing cover renders film mark");
    const rtlMissing = await tv.page.locator(".skyline-marquee-art:not(.skyline-outgoing) .skyline-cover-frame").evaluate(node => {
        const rect = node.getBoundingClientRect();
        const missing = node.querySelector(".hero-art-missing") as HTMLElement;
        return { left: rect.left, mask: getComputedStyle(missing).maskImage };
    });
    assert.equal(rtlMissing.left, 150, "RTL framed cover anchors 150 px from left edge");
    assert.equal(rtlMissing.mask, "none", "RTL framed cover missing-art mark stays unmasked");
}, catalog => {
    catalog.households.get("p-owner")?.sections.push(
        { id: "audio/row", sectionType: "recently_added", title: "Audiobooks", items: ["audiobook:ab1"] },
        { id: "coll/row", sectionType: "collection_posters", title: "Missing Art Collections", items: [], collections: [{ id: "c-missing", source: "library", title: "Missing", poster_url: "/art/404-cover.svg", item_count: 2, library_id: "12" }] },
    );
    catalog.titles.set("audiobook:ab1", { id: "audiobook:ab1", type: "audiobook", title: "Book 1", libraryId: "12", year: 2024, poster: "/art/ab1.svg" });
    enrichHome(catalog, {
        "episode:s1e12": { series_backdrop_url: undefined, backdrop_url: undefined, poster_url: undefined },
        "movie:m0005": { backdrop_url: undefined, poster_url: "/art/m5-poster.svg" },
    });
    enrichDetails(catalog, {
        "episode:s1e12": { series_backdrop_url: "/art/ep-series.svg", backdrop_url: undefined },
    });
    const route = catalog.route.bind(catalog);
    catalog.route = (method, path, profile, body) => {
        if (path.startsWith("/catalog/items/movie%3Am0005")) return problem(500, "internal", "Unavailable");
        return route(method, path, profile, body);
    };
}, undefined, { beforeMount: async tv => {
    void tv.page.route("**/art/404-cover.svg", route => route.abort());
    await tv.page.evaluate(() => { window.browseHarness.allowAudiobooks = true; });
} });

journey("For You initial loading shows the Auger wordmark and spinner without exposing innerText (#992)", async tv => {
    const held = tv.fake.hold("/recommendations/discover", true);
    await tv.page.locator('[data-focus="for_you"]').click();
    const loading = tv.page.locator('[data-view="for_you"] .home-loading');
    await loading.waitFor();
    const wordmark = loading.locator("img.auger-loading-wordmark");
    assert.equal(await wordmark.isVisible(), true);
    assert.equal(await wordmark.getAttribute("src"), "img/auger-wordmark.png");
    await tv.eventually(async () => await wordmark.evaluate(node => (node as HTMLImageElement).complete && (node as HTMLImageElement).naturalWidth > 0), "For You loading wordmark decoded");
    assert.equal(await loading.locator(".marquee-spinner").isVisible(), true);
    assert.equal(await tv.page.locator(".browse > .skyline-content").evaluate(node => (node as HTMLElement).innerText), "");
    held.release();
    await tv.page.locator('[data-view="for_you"] .browse-card').first().waitFor();
}, catalog => {
    const route = catalog.route.bind(catalog);
    catalog.route = (method, path, profile, body) => {
        const pathname = new URL(path, "https://fake.invalid").pathname;
        if (pathname === "/recommendations/discover") {
            return { status: 200, body: { items: [{ type: "popular", title: "For You", kind: "popular", items: [{ content_id: "movie:m0001", type: "movie", title: "Movie 0001" }] }] } };
        }
        return route(method, path, profile, body);
    };
});

/** The `library_id` each opened title's box set and collections reads sent, in order; null when absent. */
const scopedReads = (tv: Tv): { box: (string | null)[]; collections: (string | null)[] } => {
    const reads = tv.fake.requests.map(request => new URL(request.path, "https://fake.invalid")).filter(url => url.pathname.startsWith("/catalog/items/"));
    const library = (suffix: string): (string | null)[] => reads.filter(url => url.pathname.endsWith(suffix)).map(url => url.searchParams.get("library_id"));
    return { box: library("/box-set"), collections: library("/collections") };
};

// silo-apple 5afe0e711cbe8ef4ee2c8bad864a000b9d73896a (#1340): a row filtered to one library opens its titles there, as that
// library's page does; a row naming no library, and the row's Explore all page, open them unscoped.
journey("a single-library Home row opens its titles in that library; other rows and its full page stay Home's", async (tv, catalog) => {
    const open = async (card: string, view: string): Promise<void> => {
        await tv.page.locator(card).focus();
        await tv.page.keyboard.press("Enter");
        await tv.page.locator(`[data-view="${view}"]`).waitFor();
    };
    const settled = (count: number) => tv.eventually(async () => scopedReads(tv).box.length === count && scopedReads(tv).collections.length === count, `${count} title reads`);

    await open('[data-section="hero/opaque"] [data-focus="movie:m0004"]', "item:movie:m0004");
    await settled(1);
    await tv.remote(10009);
    await tv.page.locator('.browse[data-view="home"] [data-section="recent/12"]').waitFor();
    await open('[data-section="recent/12"] [data-focus="movie:m0002"]', "item:movie:m0002");
    await settled(2);
    assert.deepEqual(scopedReads(tv), { box: [null, "12"], collections: [null, "12"] });

    // Explore all keeps Home's scope: the section query sends no library (FakeHome refuses one), and its titles open unscoped.
    await tv.remote(10009);
    await tv.page.locator('.browse[data-view="home"] [data-section="recent/12"]').waitFor();
    await tv.page.locator('[data-section="recent/12"] .skyline-explore').focus();
    await tv.page.keyboard.press("Enter");
    await tv.page.locator('[data-view="homeSection:recent/12"] .browse-card').first().waitFor();
    assert.equal(catalog.queries.at(-1)?.library_id, undefined);
    await open('[data-view="homeSection:recent/12"] [data-focus="movie:m0003"]', "item:movie:m0003");
    await settled(3);
    assert.deepEqual(scopedReads(tv), { box: [null, "12", null], collections: [null, "12", null] });
}, catalog => {
    catalog.searchCapabilities = { ...catalog.searchCapabilities, box_sets: true, item_collections: true };
    const home = catalog.households.get("p-owner");
    home?.sections.splice(1, 1, { ...home.sections[1]!, libraryId: "12" });
});

/** One synchronous run of Up presses from the focused element, each sent where focus then is, as a held remote key repeats; the data-focus key after each press and whether it sits in the top bar. */
const upBurst = (tv: Tv, presses: number) => tv.page.evaluate(count => Array.from({ length: count }, (_, index) => {
    const target = document.activeElement ?? document.body;
    target.dispatchEvent(new KeyboardEvent("keydown", { keyCode: 38, repeat: index > 0, bubbles: true, cancelable: true }));
    const focused = document.activeElement;
    return { key: focused?.getAttribute("data-focus") ?? null, row: focused?.closest("[data-section]")?.getAttribute("data-section") ?? null, bar: focused?.closest(".browse-nav") !== null };
}), presses);

// silo-apple 198a3e90f6ba567e7aa85178f5900950ae3a0295 (#1276): on Apple TV a quick run of Up presses can outrun the rows a lazy stack
// loads above, so Up from a row below the first reaches the top bar and the shell hands it back to the first row. Every Home row
// zone exists before any key lands here, so each Up walks one row and only Up from the first row reaches the bar.
journey("a fast run of Up from the last Home row walks row by row and reaches the top bar only from the first row", async tv => {
    await tv.page.emulateMedia({ reducedMotion: "no-preference" });
    const rows = await tv.page.locator('[data-view="home"] [data-section]').evaluateAll(nodes => nodes.map(node => node.getAttribute("data-section")));
    assert.deepEqual(rows, ["hero/opaque", "recent/12", "because/opaque", "resume/opaque", "future/opaque", "for/you"]);
    await tv.page.locator('[data-section="for/you"] [data-focus="movie:m0007"]').focus();
    const homeReads = (): number => tv.fake.requests.filter(request => request.path.startsWith("/home/sections")).length;
    const reads = homeReads();
    const run = await upBurst(tv, rows.length);
    assert.deepEqual(run.slice(0, -1).map(step => step.row), ["future/opaque", "resume/opaque", "because/opaque", "recent/12", "hero/opaque"]);
    assert.ok(run.slice(0, -1).every(step => !step.bar), "no press below the first row reaches the bar");
    assert.equal(run.at(-1)?.bar, true, "Up from the first row takes the bar");
    // The bar is a native claim: Down returns to the first row without repainting Home or reading anything.
    await tv.remote(40);
    assert.equal(await tv.page.evaluate(() => document.activeElement?.closest("[data-section]")?.getAttribute("data-section")), "hero/opaque");
    assert.equal(homeReads(), reads);
});
