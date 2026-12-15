// Details seasons, episodes and lower rails against Apple TV (silo-apple 85679e7, tvOS); issue #398.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Browser } from "playwright";
import { CARD_PRESENTATION_KEY } from "../../src/contracts/v2/settings.ts";
import { FakeDetails } from "../native/support/fakeDetails.ts";
import { FakeSettings } from "../native/support/fakeSettings.ts";
import { afterPaint, launchBrowser, openTv, pauseTvClock, type Tv } from "./support/tv.ts";
import { assertPressedLook } from "./support/pressed.ts";

let browser: Browser;
before(async () => { browser = await launchBrowser(); });
after(async () => { await browser.close(); });

function railTest(name: string, body: (tv: Tv, details: FakeDetails) => Promise<void>, size?: "compact" | "standard" | "large"): void {
    test(name, async () => {
        // en-AU, as on the TV and in the Apple TV capture ("16 Oct 2018").
        const tv = await openTv(browser, { app: "browse", locale: "en-AU" });
        const details = new FakeDetails();
        tv.fake.catalog = details;
        if (size !== undefined) new FakeSettings(tv.fake).profile().set(CARD_PRESENTATION_KEY, { poster_size: size, caption: "title_metadata" });
        try {
            await tv.page.evaluate(() => window.browseHarness.connect());
            await tv.eventually(async () => tv.fake.devices.size > 0, "device code");
            tv.fake.approve([...tv.fake.devices.keys()][0] ?? "");
            await tv.jump(5000);
            await tv.eventually(() => tv.page.evaluate(() => window.browseHarness.loginPhase === "signed_in"), "login");
            await tv.page.evaluate(() => window.browseHarness.selectProfile("p-owner"));
            await tv.page.evaluate(() => window.browseHarness.mount());
            await body(tv, details);
            assert.deepEqual(tv.console, []);
        } finally { await tv.page.context().close(); }
    });
}

const SERIES = '[data-section="recently_added"] [data-focus="series:s1"]';
const MOVIE = '[data-section="recently_added"] [data-focus="movie:m0001"]';

/** Replaces the series' seasons and gives each season five episodes. */
async function routeSeasons(tv: Tv, details: FakeDetails, seasons: readonly { number: number; title: string; played?: boolean }[], episode: (number: number, index: number) => Record<string, unknown> = () => ({})): Promise<void> {
    const listed = details.route("GET", "/catalog/series/series%3As1/seasons", "p-owner")?.body as { items: Record<string, unknown>[] };
    const episodes = details.route("GET", "/catalog/series/series%3As1/seasons/1/episodes", "p-owner")?.body as { items: Record<string, unknown>[] };
    await tv.page.route("**/api/v2/catalog/series/series%3As1/seasons?**", route => route.fulfill({ json: { items: seasons.map(season => ({ ...listed.items[0], content_id: `season:${season.number}`, season_number: season.number, title: season.title, episode_count: 5, user_data: { played: season.played === true } })) } }));
    await tv.page.route("**/api/v2/catalog/series/series%3As1/seasons/*/episodes?**", route => {
        const number = Number(/seasons\/(\d+)\/episodes/.exec(route.request().url())?.[1]);
        return route.fulfill({ json: { items: Array.from({ length: 5 }, (_, index) => ({ ...episodes.items[0], content_id: `episode:rail:${number}:${index}`, season_number: number, episode_number: index + 1, ...episode(number, index) })) } });
    });
}

railTest("season pills match Apple TV's text, padding and spacing", async (tv, details) => {
    await routeSeasons(tv, details, Array.from({ length: 8 }, (_, index) => ({ number: index + 1, title: `Season ${index + 1}` })));
    await tv.page.locator(SERIES).first().click();
    await tv.page.locator('[data-focus="episode:rail:1:0"]').waitFor();
    const pills = await tv.page.locator(".details-season-chips .browse-button").evaluateAll(nodes => nodes.map(node => {
        const box = node.getBoundingClientRect(), style = getComputedStyle(node);
        return { left: box.left, right: box.right, height: box.height, color: style.color, size: style.fontSize, weight: style.fontWeight, border: style.borderTopWidth };
    }));
    assert.equal(pills.length, 8);
    // Apple TV capture, The Rookie: Season 1 to Season 8 spans x100 to x1297.
    assert.ok(Math.abs(pills[0]!.left - 100) <= 2, `first pill starts at ${pills[0]!.left}`);
    assert.ok(Math.abs(pills[7]!.right - 1297) <= 2, `last pill ends at ${pills[7]!.right}`);
    for (const pill of pills) {
        assert.equal(pill.height, 52);
        assert.equal(pill.border, "0px");
        assert.equal(pill.size, "21.307px");
        assert.equal(pill.color, "rgb(255, 255, 255)");
    }
    assert.deepEqual(pills.map(pill => pill.weight), ["600", "500", "500", "500", "500", "500", "500", "500"]);
    for (let index = 1; index < pills.length; index++) assert.ok(Math.abs(pills[index]!.left - pills[index - 1]!.right - 12) < 0.5, "12pt between pills");
});

railTest("episode captions use Apple TV's code, date line, still and watched styling", async (tv, details) => {
    await routeSeasons(tv, details, [{ number: 1, title: "Season 1" }], (_number, index) => ({ title: index === 1 ? "" : `Episode ${index + 1}`, air_date: "2018-10-16", runtime: 43, user_data: { played: index === 2 } }));
    await tv.page.locator(SERIES).first().click();
    await tv.page.locator('[data-focus="episode:rail:1:4"]').waitFor();
    await tv.jump(500);
    const card = (index: number) => tv.page.locator(`[data-focus="episode:rail:1:${index}"]`);
    // EpisodeCardCaption.railTitle: just the code when the episode has no title.
    assert.equal(await card(1).locator(".browse-card-title").innerText(), "S01E02");
    assert.equal(await card(3).locator(".browse-card-title").innerText(), "S01E04 · Episode 4");
    const meta = await card(3).locator(".details-episode-meta").evaluate(node => {
        const style = getComputedStyle(node), range = document.createRange();
        range.selectNodeContents(node);
        return { text: node.textContent, size: style.fontSize, weight: style.fontWeight, space: style.whiteSpace, width: range.getBoundingClientRect().width };
    });
    assert.equal(meta.text, "16 Oct 2018  ·  43m");
    assert.deepEqual([meta.size, meta.weight, meta.space], ["16.4645px", "500", "pre"]);
    // The Apple TV capture draws "16 Oct 2018  ·  43m" 150-152px wide.
    assert.ok(Math.abs(meta.width - 151) <= 2, `date line is ${meta.width}px wide`);
    const still = await card(2).locator(".browse-art").evaluate(node => {
        const dim = node.querySelector(".details-episode-dim"), badge = node.querySelector(".browse-watched");
        const box = node.getBoundingClientRect(), badgeBox = badge?.getBoundingClientRect();
        return { radius: getComputedStyle(node).borderTopLeftRadius, shadow: getComputedStyle(node).boxShadow, dim: dim === null ? null : getComputedStyle(dim).backgroundColor, inset: badgeBox === undefined ? null : [box.right - badgeBox.right, badgeBox.top - box.top] };
    });
    assert.deepEqual(still, { radius: "18px", shadow: "none", dim: "rgba(0, 0, 0, 0.35)", inset: [12, 12] });
    assert.equal(await card(3).locator(".details-episode-dim").count(), 0, "an unwatched still is not dimmed");
});

railTest("a loading season holds the rail with Apple TV's four skeleton cards", async (tv, details) => {
    await routeSeasons(tv, details, [{ number: 1, title: "Season 1" }]);
    let release: (() => Promise<void>) | undefined;
    await tv.page.route("**/api/v2/catalog/series/series%3As1/seasons/1/episodes?**", route => { release = () => route.fallback(); });
    await tv.page.locator(SERIES).first().click();
    await tv.page.locator(".details-episodes-placeholder").waitFor();
    // The removed sentence was a status line; the Play button may still read "Loading episodes…" until its target lands.
    assert.equal(await tv.page.locator(".browse-text", { hasText: "Loading episodes…" }).count(), 0, "no loading sentence under the pills");
    const skeleton = await tv.page.locator(".details-episodes-placeholder").evaluate(row => {
        const box = (node: Element | null) => { const rect = node?.getBoundingClientRect(); return rect === undefined ? null : [rect.width, rect.height]; };
        const card = row.querySelector(".details-episode-placeholder"), still = card?.querySelector(".details-episode-placeholder-still");
        const second = row.querySelectorAll(".details-episode-placeholder")[1];
        return {
            cards: row.querySelectorAll(".details-episode-placeholder").length,
            height: row.getBoundingClientRect().height,
            hidden: row.getAttribute("aria-hidden"),
            still: box(still ?? null), radius: still === null || still === undefined ? null : getComputedStyle(still).borderTopLeftRadius, fill: still === null || still === undefined ? null : getComputedStyle(still).backgroundColor,
            left: still?.getBoundingClientRect().left, spacing: (second?.getBoundingClientRect().left ?? 0) - (card?.getBoundingClientRect().right ?? 0),
            title: box(card?.querySelector(".details-episode-placeholder-title") ?? null), titleFill: getComputedStyle(card!.querySelector(".details-episode-placeholder-title")!).backgroundColor,
            meta: box(card?.querySelector(".details-episode-placeholder-meta") ?? null), metaFill: getComputedStyle(card!.querySelector(".details-episode-placeholder-meta")!).backgroundColor,
        };
    });
    // TVEpisodeRailPlaceholder at the standard size: 360x200 stills 40 apart, radius 18, siloSurfaceElevated, at horizontalInset 100.
    assert.deepEqual(skeleton, { cards: 4, height: 298, hidden: "true", still: [360, 200], radius: "18px", fill: "rgb(21, 23, 28)", left: 100, spacing: 40, title: [112, 15], titleFill: "rgba(255, 255, 255, 0.22)", meta: [84, 13], metaFill: "rgba(255, 255, 255, 0.16)" });
    const railHeight = () => tv.page.locator(".details-series-rail").evaluate(node => node.getBoundingClientRect().height);
    const reserved = await railHeight();
    await release?.();
    await tv.page.locator('[data-focus="episode:rail:1:0"]').waitFor();
    assert.equal(await tv.page.locator(".details-episodes-placeholder").count(), 0);
    assert.equal(await railHeight(), reserved, "the reserved height keeps the rails below still");
});

railTest("an empty season reads No episodes available in the reserved rail height", async (tv, details) => {
    // A loaded empty season is crossed, so only a window with no episodes at all is empty (SeriesEpisodeWindow).
    await routeSeasons(tv, details, [{ number: 1, title: "Season 1" }]);
    await tv.page.route("**/api/v2/catalog/series/series%3As1/seasons/1/episodes?**", route => route.fulfill({ json: { items: [] } }));
    await tv.page.locator(SERIES).first().click();
    const empty = tv.page.locator(".details-episodes-empty");
    await empty.waitFor();
    assert.equal(await tv.page.getByText("This season has no episodes yet.", { exact: true }).count(), 0);
    assert.deepEqual(await empty.evaluate(node => { const style = getComputedStyle(node), box = node.getBoundingClientRect(); return { text: node.textContent, size: style.fontSize, color: style.color, height: box.height, left: box.left + parseFloat(style.paddingLeft) }; }),
        { text: "No episodes available", size: "21.307px", color: "rgba(237, 237, 237, 0.6)", height: 298, left: 100 });
});

railTest("a series without seasons keeps the pill row and reads No episodes available", async (tv, details) => {
    await routeSeasons(tv, details, []);
    await tv.page.locator(SERIES).first().click();
    const empty = tv.page.locator(".details-episodes-empty");
    await empty.waitFor();
    assert.equal(await tv.page.getByText("This series has no seasons yet.", { exact: true }).count(), 0);
    // Loaded and empty, Apple's four placeholder pills keep their 60pt row at opacity 0.
    assert.deepEqual(await tv.page.locator(".details-season-placeholders").evaluate(row => ({ height: row.getBoundingClientRect().height, visibility: getComputedStyle(row).visibility, pills: [...row.children].map(pill => { const box = pill.getBoundingClientRect(); return [box.width, box.height, getComputedStyle(pill).borderTopLeftRadius]; }) })),
        { height: 60, visibility: "hidden", pills: Array.from({ length: 4 }, () => [170, 48, "10px"]) });
});

railTest("season pills sort by number with Specials last and fall back to Apple's labels", async (tv, details) => {
    await routeSeasons(tv, details, [{ number: 0, title: "" }, { number: 2, title: "" }, { number: 1, title: "Pilot Season" }, { number: 2, title: "Duplicate" }]);
    await tv.page.locator(SERIES).first().click();
    await tv.page.locator('[data-focus="season:1"]').waitFor();
    assert.deepEqual(await tv.page.locator(".details-season-chips .browse-button").allInnerTexts(), ["Pilot Season", "Season 2", "Specials"]);
});

railTest("a focused season pill takes Apple's shadow and paints white at once", async (tv, details) => {
    await routeSeasons(tv, details, [{ number: 1, title: "Season 1" }, { number: 2, title: "Season 2" }]);
    await tv.page.locator(SERIES).first().click();
    await tv.page.locator('[data-focus="episode:rail:1:0"]').waitFor();
    const style = (season: number) => tv.page.locator(`[data-focus="season:${season}"]`).evaluate(node => getComputedStyle(node).boxShadow);
    // Read in the same task as the focus, before the 70ms season activation selects the pill. Tizen drops Apple's
    // 70ms white dwell (docs/parity-decisions.md, No motion), so the unselected pill is white with no transition.
    assert.deepEqual(await tv.page.locator('[data-focus="season:2"]').evaluate(node => {
        (node as HTMLElement).focus();
        const computed = getComputedStyle(node);
        return { pressed: node.getAttribute("aria-pressed"), background: computed.backgroundColor, color: computed.color, transition: computed.transitionDuration };
    }), { pressed: "false", background: "rgb(255, 255, 255)", color: "rgb(0, 0, 0)", transition: "0s" });
    assert.equal(await style(2), "rgba(0, 0, 0, 0.28) 0px 4px 20px 0px", "TVSeriesModeTabStyle focused shadow");
    await tv.page.locator('[data-focus="season:2"][aria-pressed="true"]').waitFor();
    assert.equal(await style(1), "none");
});

const LOCAL_TRAILER = { content_id: "extra:1", title: "Official Trailer", kind: "trailer", duration: 90 };
const BOX_SET = {
    id: "1241", library_id: "12", title: "Harry Potter Collection", overview: "Wizards.", poster_url: "/art/potter.svg", movie_count: 2, played_count: 0, first_year: 2001, last_year: 2002,
    items: [{ content_id: "movie:m0001", type: "movie", title: "Philosopher's Stone", year: 2001, poster_url: "/art/hp1.svg" }, { content_id: "movie:m0002", type: "movie", title: "Chamber of Secrets", year: 2002, poster_url: "/art/hp2.svg" }],
};

/** The Last Signal with a local trailer, a box set and the given cast. */
async function routeMovie(tv: Tv, details: FakeDetails, change: (body: Record<string, unknown>) => Record<string, unknown> = body => body): Promise<void> {
    details.searchCapabilities = { ...details.searchCapabilities, box_sets: true };
    const body = details.route("GET", "/catalog/items/movie%3Am0001", "p-owner")?.body as Record<string, unknown>;
    await tv.page.route("**/api/v2/catalog/items/movie%3Am0001?**", route => route.fulfill({ json: change({ ...body, extras: [LOCAL_TRAILER] }) }));
    await tv.page.route("**/api/v2/catalog/items/movie%3Am0001/box-set?**", route => route.fulfill({ json: { box_set: BOX_SET } }));
}

const headings = (tv: Tv): Promise<string[]> => tv.page.locator(".browse > .browse-section-title, .details-facts > .browse-section-title").allInnerTexts();

railTest("movie sections follow Apple TV's order and lower-rail radii", async (tv, details) => {
    await routeMovie(tv, details);
    await tv.page.locator(MOVIE).first().click();
    await tv.page.locator('.box-set-row [data-focus="box-set-explore"]').waitFor();
    await tv.page.locator('[data-detail-section="related"] .browse-card').first().waitFor();
    assert.deepEqual(await headings(tv), ["Cast & Crew", "Trailers & More", "Harry Potter Collection", "Related Movies", "Details"]);
    // A late answer repaints the rails; a style read of a node that has just been replaced reports an empty value, so read until it holds one.
    const radius = async (selector: string): Promise<string> => {
        let value = "";
        await tv.eventually(async () => { value = await tv.page.locator(selector).first().evaluate(node => getComputedStyle(node).borderTopLeftRadius).catch(() => ""); return value !== ""; }, `${selector} radius`);
        return value;
    };
    assert.equal(await radius(".box-set-row .browse-card:not(.skyline-explore) .browse-art"), "12px");
    assert.equal(await radius(".box-set-row .skyline-explore .browse-art"), "12px");
    await tv.page.locator(".details-facts-table").focus();
    assert.equal(await tv.page.locator(".details-facts-table").evaluate(node => getComputedStyle(node, "::before").borderTopLeftRadius), "8px");
});

for (const [size, width] of [["compact", 189.2], ["large", 264]] as const) railTest(`the box set row scales its cards at the ${size} card size`, async (tv, details) => {
    await routeMovie(tv, details);
    await tv.page.locator(MOVIE).first().click();
    await tv.page.locator('.box-set-row [data-focus="box-set-explore"]').waitFor();
    // Later answers (watchlist and favorites membership, settings) repaint Details and replace the row. locator.evaluateAll
    // finds the cards and measures them in separate browser turns, so a repaint between the two measures detached cards
    // as 0 px. Find and measure them in one turn.
    const boxes = await tv.page.evaluate(() => [...document.querySelectorAll(".box-set-row .browse-art")].map(node => { const box = node.getBoundingClientRect(); return [box.width, box.height]; }));
    // TVMediaCard.artworkSize: 220 times 0.86 or 1.2, with a 2:3 poster; Explore all takes the same size.
    assert.equal(boxes.length, 3);
    for (const [w, h] of boxes) { assert.ok(Math.abs(w! - width) < 0.05, `card ${w}px wide`); assert.ok(Math.abs(h! - width * 1.5) < 0.25, `card ${h}px tall`); }
}, size);

// CardWatchStatus sizes from the poster it sits on (CardWatchStatus.swift:29-30, :58): 22 and 8 points at 185 wide.
// TVBoxSetRow draws 220-wide TVMediaCards scaled by the card size (TVBoxSetRow.swift:20,48); the box set page's grid
// is 220 wide (BoxSetDetailView.swift:246) and does not scale here (browse.css box-set-grid).
railTest("the box set row and page size the watched check from their own posters", async (tv, details) => {
    await routeMovie(tv, details);
    const watched = { ...BOX_SET, items: BOX_SET.items.map(item => ({ ...item, user_state: { played: item.content_id === "movie:m0002" } })) };
    await tv.page.route("**/api/v2/catalog/items/movie%3Am0001/box-set?**", route => route.fulfill({ json: { box_set: watched } }));
    await tv.page.route("**/api/v2/catalog/box-sets/1241?**", route => route.fulfill({ json: watched }));
    const measure = (scope: string) => tv.page.evaluate(scope => {
        const art = document.querySelector(`${scope} [data-focus="movie:m0002"] .browse-art`), mark = art?.querySelector(".card-watch-status-played");
        if (art === null || art === undefined || mark === null || mark === undefined) return undefined;
        const a = art.getBoundingClientRect(), m = mark.getBoundingClientRect();
        return { poster: a.width, size: m.width, inset: a.right - m.right };
    }, scope);
    await tv.page.locator(MOVIE).first().click();
    await tv.page.locator('.box-set-row [data-focus="movie:m0002"] .card-watch-status-played').waitFor();
    const row = await measure(".box-set-row");
    assert.ok(row !== undefined && Math.abs(row.poster - 264) < 0.05, `row poster ${row?.poster}`);
    assert.ok(Math.abs(row.size - 22 * 264 / 185) < 0.05, `row check ${row.size}px`);
    assert.ok(Math.abs(row.inset - 8 * 264 / 185) < 0.05, `row inset ${row.inset}px`);
    await tv.page.locator('.box-set-row [data-focus="box-set-explore"]').click();
    await tv.page.locator('.box-set-grid [data-focus="movie:m0002"] .card-watch-status-played').waitFor();
    const page = await measure(".box-set-grid");
    assert.ok(page !== undefined && page.poster === 220, `page poster ${page?.poster}`);
    assert.ok(Math.abs(page.size - 22 * 220 / 185) < 0.05, `page check ${page.size}px`);
    assert.ok(Math.abs(page.inset - 8 * 220 / 185) < 0.05, `page inset ${page.inset}px`);
}, "large");

railTest("an empty facts list keeps the Details header, and a credit without a character has no role line", async (tv, details) => {
    await routeMovie(tv, details, body => ({ ...body, cast: [{ person_id: "7", name: "River Vale", character: "Alex", order: 0 }, { name: "Morgan Lane", character: "", order: 1 }], crew: [], studios: [], countries: [], original_language: undefined, genres: [], release_date: undefined, premiere_date: undefined, year: undefined }));
    await tv.page.locator(MOVIE).first().click();
    await tv.page.locator('.box-set-row [data-focus="box-set-explore"]').waitFor();
    assert.equal(await tv.page.locator(".details-facts > .browse-section-title").innerText(), "Details");
    assert.deepEqual(await tv.page.locator(".details-people .browse-card").evaluateAll(cards => cards.map(card => card.querySelectorAll(".browse-card-subtitle").length)), [1, 0]);
});

/** Opens the movie with its box set and Related loaded, then focuses the first Trailers & More card. */
async function focusTrailers(tv: Tv, details: FakeDetails): Promise<void> {
    await routeMovie(tv, details);
    await tv.page.locator(MOVIE).first().click();
    await tv.page.locator('.box-set-row [data-focus="box-set-explore"]').waitFor();
    await tv.page.locator('[data-detail-section="related"] .browse-card').first().waitFor();
    await tv.page.evaluate(() => document.fonts.ready);
    await tv.page.locator(".details-extras [data-focus]").first().focus();
    await tv.jump(500);
}

const boxSetPlace = (tv: Tv) => tv.page.evaluate(() => {
    const page = document.querySelector<HTMLElement>(".browse"), row = document.querySelector(".box-set-row");
    return { heading: row?.previousElementSibling?.getBoundingClientRect().top ?? NaN, scroll: page?.scrollTop ?? NaN, focused: row?.contains(document.activeElement) === true };
});

// TVMovieDetailView.swift:111-115,140-143 and TVDetailFocusScroll.swift:81 centre the box set section like Related:
// the same header, spacing and 12pt-padded rail of 220-wide TVMediaCards (TVBoxSetRow.swift:20-27,67), so the same heading.
for (const size of ["compact", "standard", "large"] as const) railTest(`Down into the box set row centres its section like Apple TV at the ${size} card size`, async (tv, details) => {
    const growth = 330 * ({ compact: 0.86, standard: 1, large: 1.2 })[size] - 330 * 0.86;
    await focusTrailers(tv, details);
    await tv.remote(40); await tv.jump(500);
    const landed = await boxSetPlace(tv);
    assert.ok(landed.focused, "Down enters the box set row");
    assert.equal(await tv.focused(), "movie:m0001", "on the film on screen");
    assert.ok(Math.abs(landed.heading - (321 - growth / 2)) <= 2, `heading ${landed.heading} target ${321 - growth / 2}`);
    // onChange(of: focusedPosterRailId) fires once per rail entry; moving along the row does not scroll again or fetch.
    const reads = tv.fake.requests.length;
    await tv.remote(39); await tv.jump(500);
    assert.equal(await tv.focused(), "movie:m0002");
    assert.equal((await boxSetPlace(tv)).scroll, landed.scroll);
    assert.equal(tv.fake.requests.length, reads, "horizontal focus does not fetch");
    // Up from Related enters the box set again and takes the same centred place.
    await tv.remote(40); await tv.jump(500);
    await tv.remote(38); await tv.jump(500);
    const back = await boxSetPlace(tv);
    assert.ok(back.focused, "Up from Related enters the box set row");
    assert.ok(Math.abs(back.heading - (321 - growth / 2)) <= 2, `Up heading ${back.heading}`);
}, size);

// TVDetailFocusScroll.swift:57,102-104 centres with withAnimation(.easeInOut(duration: 0.45)); Tizen lands at once (docs/parity-decisions.md, No motion).
railTest("the box set centring scroll lands at once", async (tv, details) => {
    await focusTrailers(tv, details);
    await pauseTvClock(tv);
    const from = (await boxSetPlace(tv)).scroll;
    await tv.remote(40);
    const landed = await boxSetPlace(tv), at = landed.scroll;
    assert.ok(landed.focused, "Down enters the box set row");
    assert.ok(at - from > 100, `scrolled from ${from} to ${at}`);
    await tv.page.clock.runFor(500);
    assert.equal((await boxSetPlace(tv)).scroll, at, "no frame moves the page after the press");
});

railTest("Cast and Related always enter on their first card", async (tv, details) => {
    await routeMovie(tv, details);
    await tv.page.locator(MOVIE).first().click();
    const people = tv.page.locator(".details-people [data-focus]");
    await people.nth(1).waitFor();
    await tv.page.locator('[data-detail-section="related"] .browse-card').nth(2).waitFor();
    // A late answer reorders or replaces the rails, so the first card read below would not be the one a press lands on; wait for them to settle.
    await tv.eventually(async () => tv.pendingReplies <= tv.fake.heldReplies, "Details answers delivered");
    await afterPaint(tv);
    await people.nth(1).focus();
    await tv.remote(38);
    assert.equal(await tv.page.locator(".details-people :focus").count(), 0, "Up leaves the cast rail");
    await tv.remote(40);
    assert.equal(await tv.focused(), await people.first().getAttribute("data-focus"), "Down re-enters the cast rail on the first person");
    const related = tv.page.locator('[data-detail-section="related"] .browse-card');
    await related.nth(2).focus();
    await tv.remote(38);
    assert.equal(await tv.page.locator('[data-detail-section="related"] :focus').count(), 0, "Up leaves the related rail");
    await tv.remote(40);
    assert.equal(await tv.focused(), await related.first().getAttribute("data-focus"), "Down re-enters the related rail on the first title");
});

railTest("Related loads behind four 220x330 placeholders and then shows twelve titles", async (tv, details) => {
    let release: (() => Promise<void>) | undefined, limit: string | null = null;
    await tv.page.route("**/api/v2/recommendations/similar/**", route => {
        limit = new URL(route.request().url()).searchParams.get("limit");
        release = () => route.fulfill({ json: { items: Array.from({ length: 15 }, (_, index) => index === 3 ? { content_id: "movie:m0001", type: "movie", title: "The Last Signal" } : { content_id: `movie:r${index}`, type: "movie", title: `Related ${index}` }) } });
    });
    await tv.page.locator(MOVIE).first().click();
    const placeholders = tv.page.locator(".details-related-placeholder");
    await placeholders.first().waitFor();
    assert.equal(await tv.page.getByText("Loading related titles.", { exact: true }).count(), 0, "no loading sentence");
    // One read in the page: a repaint can replace the placeholders between a locator query and its evaluation.
    const read = () => tv.page.evaluate(() => [...document.querySelectorAll(".details-related-placeholder")].map(node => { const box = node.getBoundingClientRect(), style = getComputedStyle(node); return [box.width, box.height, style.borderTopLeftRadius, style.backgroundColor]; }));
    await tv.eventually(async () => (await read()).length === 4 && (await read()).every(([width]) => width === 220), "four laid-out placeholders");
    assert.deepEqual(await read(), Array.from({ length: 4 }, () => [220, 330, "12px", "rgb(21, 23, 28)"]));
    assert.equal(limit, "12", "TVSimilarRail asks for 12");
    await release?.();
    await tv.page.locator('[data-detail-section="related"] .browse-card').first().waitFor();
    // TVSimilarRail keeps the server's first 12, including the title on screen.
    assert.deepEqual(await tv.page.locator('[data-detail-section="related"] .browse-card').evaluateAll(cards => cards.map(card => card.getAttribute("data-focus"))),
        Array.from({ length: 12 }, (_, index) => index === 3 ? "movie:m0001" : `movie:r${index}`));
}, "large");

railTest("a related pick replaces a page a related pick opened, so Back skips it", async (tv) => {
    // Each movie's similar list: the title on screen, the movie under it, then two others.
    const similar: Record<string, string[]> = { "movie%3Am0001": ["movie:m0004", "movie:m0005"], "movie%3Am0004": ["movie:m0004", "movie:m0001", "movie:m0005"], "movie%3Am0005": ["movie:m0006"], "movie%3Am0006": ["movie:m0004"] };
    await tv.page.route("**/api/v2/recommendations/similar/**", route => {
        const id = /similar\/([^?]+)/.exec(route.request().url())?.[1] ?? "";
        return route.fulfill({ json: { items: (similar[id] ?? []).map(content => ({ content_id: content, type: "movie", title: content })) } });
    });
    const view = () => tv.page.evaluate(() => document.querySelector(".browse")?.getAttribute("data-view") ?? null);
    const showing = (name: string) => tv.eventually(async () => await view() === name, `the ${name} view`);
    const pick = async (id: string) => { const card = tv.page.locator(`[data-detail-section="related"] [data-focus="${id}"]`); await card.waitFor(); await card.click(); };
    await tv.page.locator(MOVIE).first().click();
    await showing("item:movie:m0001");
    // A to B to C: Back from C returns to A.
    await pick("movie:m0005");
    await showing("item:movie:m0005");
    await pick("movie:m0006");
    await showing("item:movie:m0006");
    await tv.remote(10009);
    await showing("item:movie:m0001");
    // From B, the title already showing opens nothing, and A goes back to A.
    await pick("movie:m0004");
    await showing("item:movie:m0004");
    await pick("movie:m0004");
    await tv.jump(500);
    assert.equal(await view(), "item:movie:m0004");
    await pick("movie:m0001");
    await showing("item:movie:m0001");
    await tv.remote(10009);
    await tv.eventually(async () => !(await view() ?? "").startsWith("item:"), "Back from A leaves Details: B was not kept under it");
});

railTest("holding Select on a season pill offers only Mark Season Watched or Unwatched", async (tv, details) => {
    await tv.page.locator(SERIES).first().click();
    const pill = tv.page.locator('[data-focus="season:1"]');
    await tv.page.locator('[data-focus^="episode:"]').first().waitFor();
    await pill.focus();
    await tv.page.keyboard.down("Enter");
    await tv.jump(400);
    await tv.down(13, false);
    await tv.jump(250);
    await tv.page.keyboard.up("Enter");
    const menu = tv.page.getByRole("menu");
    await menu.getByRole("menuitem", { name: "Mark Season Unwatched", exact: true }).waitFor();
    assert.deepEqual(await menu.locator(".card-menu-label").allInnerTexts(), ["Mark Season Unwatched"]);
    await tv.remote(10009);
    await tv.eventually(async () => await menu.count() === 0, "Back dismisses the menu");
    assert.equal(await tv.focused(), "season:1");
    await pill.focus(); await tv.down(13); await tv.jump(650); await tv.up(13);
    const before = details.mutations.length;
    await menu.getByRole("menuitem", { name: "Mark Season Unwatched", exact: true }).click();
    await tv.eventually(async () => await menu.count() === 0, "choosing the row closes the menu");
    await tv.eventually(async () => details.mutations.length > before, "season watched change sent");
});

railTest("a related episode keeps its season when it replaces a related page, and is not the series on screen", async (tv) => {
    const episode = { content_id: "episode:s1e21", type: "episode", series_id: "series:s1", season_number: 2, episode_number: 1, title: "Harbor Lights chapter 2.1" };
    const similar: Record<string, Record<string, unknown>[]> = { "movie%3Am0001": [{ content_id: "series:s1", type: "series", title: "Harbor Lights" }], "series%3As1": [episode] };
    await tv.page.route("**/api/v2/recommendations/similar/**", route => route.fulfill({ json: { items: similar[/similar\/([^?]+)/.exec(route.request().url())?.[1] ?? ""] ?? [] } }));
    const view = () => tv.page.evaluate(() => document.querySelector(".browse")?.getAttribute("data-view") ?? null);
    await tv.page.locator(MOVIE).first().click();
    const series = tv.page.locator('[data-detail-section="related"] [data-focus="series:s1"]');
    await series.waitFor();
    await series.click();
    await tv.eventually(async () => await view() === "item:series:s1", "series from Related");
    const related = tv.page.locator('[data-detail-section="related"] .browse-card').first();
    await related.waitFor();
    await related.click();
    // An episode of the series on screen opens that series in its season: a different title, so it replaces the page.
    await tv.page.locator('[data-focus="season:2"][aria-pressed="true"]').waitFor();
    await tv.remote(10009);
    await tv.eventually(async () => await view() === "item:movie:m0001", "Back returns to the movie the rail started from");
});

// silo-apple dce56e3c, tvOS only. TVSeriesModeTabStyle (TVSeriesDetailView.swift:1291): 0.98, snapped, no focus scale.
// TVAnchoredEpisodeButtonStyle (TVEpisodeRail.swift:477-481): opacity 0.96 over easeOut 0.12 s, which Tizen snaps (docs/parity-decisions.md, No motion); it takes no 0.97 art scale
// (`tvCardLift(isFocused:)` is called without isPressed, TVEpisodeRail.swift:~506, TVCardFocusStyle.swift:158).
for (const reduced of [false, true]) {
    railTest(`a season pill snaps to 0.98 on held Select (reduced motion: ${reduced})`, async (tv, details) => {
        await tv.page.emulateMedia({ reducedMotion: reduced ? "reduce" : "no-preference" });
        await routeSeasons(tv, details, [{ number: 1, title: "Season 1" }, { number: 2, title: "Season 2" }]);
        await tv.page.locator(SERIES).first().click();
        await tv.page.locator('[data-focus="episode:rail:1:0"]').waitFor();
        await assertPressedLook(tv, tv.page.locator('[data-focus="season:2"]'), { focusScale: 1, heldScale: 0.98, heldOpacity: 1 }, reduced);
    });
    railTest(`an anchored episode card dims to 0.96 on held Select and keeps its lift (reduced motion: ${reduced})`, async (tv, details) => {
        await tv.page.emulateMedia({ reducedMotion: reduced ? "reduce" : "no-preference" });
        await routeSeasons(tv, details, [{ number: 1, title: "Season 1" }]);
        await tv.page.locator(SERIES).first().click();
        await tv.page.locator('[data-focus="episode:rail:1:1"]').waitFor();
        await tv.jump(500);
        const lift = reduced ? 1 : 1.05;
        await assertPressedLook(tv, tv.page.locator('[data-focus="episode:rail:1:1"]'), { focusScale: lift, heldScale: lift, heldOpacity: 0.96, face: ".browse-art" }, reduced);
    });
}

/** Season 1 of series:s1 as the given rows, and the series detail changed by `change`. */
async function routeEpisodes(tv: Tv, details: FakeDetails, rows: readonly Record<string, unknown>[], change: (body: Record<string, unknown>) => Record<string, unknown> = body => body): Promise<void> {
    await routeSeasons(tv, details, [{ number: 1, title: "Season 1" }]);
    const episodes = details.route("GET", "/catalog/series/series%3As1/seasons/1/episodes", "p-owner")?.body as { items: Record<string, unknown>[] };
    await tv.page.route("**/api/v2/catalog/series/series%3As1/seasons/*/episodes?**", route => route.fulfill({ json: { items: rows.map(row => ({ ...episodes.items[0], season_number: 1, ...row })) } }));
    const series = details.route("GET", "/catalog/items/series%3As1", "p-owner")?.body as Record<string, unknown>;
    await tv.page.route("**/api/v2/catalog/items/series%3As1?**", route => route.fulfill({ json: change({ ...series }) }));
}

const FOLDED = { content_id: "episode:e1", episode_number: 1, episode_number_end: 2, title: "Aliens of London", overview: "First part.", air_date: "2018-10-16", runtime: 90, user_data: { played: false }, spanned_episodes: [{ content_id: "episode:e2", episode_number: 2, title: "World War Three", overview: "Second part." }] };
const AFTER = { content_id: "episode:e3", episode_number: 3, title: "The Long Game", overview: "Third.", air_date: "2018-10-23", runtime: 45, user_data: { played: false } };

railTest("a multi-episode video is one rail card with its range code and episode count (silo-apple 45978a13)", async (tv, details) => {
    await routeEpisodes(tv, details, [FOLDED, AFTER]);
    await tv.page.locator(SERIES).first().click();
    await tv.page.locator('[data-focus="episode:e3"]').waitFor();
    assert.deepEqual(await tv.page.locator(".details-series-rail .browse-card-title").allInnerTexts(), ["S01E01–E02 · Aliens of London", "S01E03 · The Long Game"], "the folded episode has no card of its own");
    const range = tv.page.locator('[data-focus="episode:e1"] .details-episode-range');
    assert.equal(await range.innerText(), "2 episodes");
    assert.equal(await range.locator(".details-episode-range-icon").count(), 1);
    assert.equal(await tv.page.locator('[data-focus="episode:e3"] .details-episode-range').count(), 0);
    assert.equal(await tv.page.locator('[data-focus="next-episode"]').innerText(), "Play S1·E1–E2");
});

railTest("the hero's episode tabs sit above the action row, and focus on a tab shows that episode's synopsis", async (tv, details) => {
    await routeEpisodes(tv, details, [FOLDED, AFTER]);
    await tv.page.locator(SERIES).first().click();
    // The hero names the rail's focused episode (TVSeriesDetailView.displayedEpisode), so the tabs follow focus on the E1–E2 card.
    await tv.page.locator('[data-focus="episode:e1"]').focus();
    const tabs = tv.page.locator(".details-episode-parts .browse-button");
    await tabs.first().waitFor();
    assert.deepEqual(await tabs.allInnerTexts(), ["E1", "E2"]);
    assert.equal(await tv.page.locator(".details-episode-parts.browse-row").count(), 0, "conditional hero part tabs must not carry .browse-row or they shift FocusHost rail scroll indices");
    assert.deepEqual(await tabs.evaluateAll(nodes => nodes.map(node => [node.getAttribute("aria-label"), node.getAttribute("aria-pressed")])), [["Episode 1, Aliens of London", "true"], ["Episode 2, World War Three", "false"]]);
    const overview = tv.page.locator(".details-overview-with-parts");
    assert.equal(await overview.innerText(), "Aliens of London · First part.");
    await tv.page.locator('[data-focus="next-episode"]').focus();
    await tv.remote(38); await tv.jump(100);
    await tv.eventually(() => tv.page.evaluate(() => document.activeElement?.getAttribute("data-focus") === "part:episode:e1"), "Up from Play lands on the selected tab");
    await tv.remote(39); await tv.jump(100);
    await tv.eventually(async () => await overview.innerText() === "World War Three · Second part.", "focus selects the second episode's synopsis");
    assert.equal(await tv.page.locator('[data-focus="part:episode:e2"]').getAttribute("aria-pressed"), "true");
    await tv.remote(40); await tv.jump(100);
    await tv.eventually(() => tv.page.evaluate(() => document.activeElement?.getAttribute("data-focus") === "next-episode"), "Down returns to the action row");
});

railTest("a multi-episode video whose parts share one synopsis shows no tabs", async (tv, details) => {
    await routeEpisodes(tv, details, [{ ...FOLDED, spanned_episodes: [{ content_id: "episode:e2", episode_number: 2, title: "World War Three", overview: "First part." }] }, AFTER]);
    await tv.page.locator(SERIES).first().click();
    await tv.page.locator('[data-focus="episode:e3"]').waitFor();
    assert.equal(await tv.page.locator(".details-episode-parts").count(), 0);
    assert.equal(await tv.page.locator(".details-overview-with-parts").count(), 0);
});

railTest("a date-labeled series names its episodes by title and air date, never by synthetic numbers (silo-apple 5495cdfc)", async (tv, details) => {
    const games = [
        { content_id: "episode:g1", season_number: 2026, episode_number: 296, title: "Lakers vs Celtics", air_date: "2026-11-20", runtime: 150, user_data: { played: false } },
        { content_id: "episode:g2", season_number: 2026, episode_number: 297, title: "", air_date: "2026-11-21", runtime: 150, user_data: { played: false } },
    ];
    await routeEpisodes(tv, details, games, body => ({ ...body, episode_labels: "air_date" }));
    await tv.page.locator(SERIES).first().click();
    await tv.page.locator('[data-focus="episode:g2"]').waitFor();
    assert.deepEqual(await tv.page.locator(".details-series-rail .browse-card-title").allInnerTexts(), ["Lakers vs Celtics", "21 Nov 2026"]);
    assert.equal(await tv.page.locator('[data-focus="next-episode"]').innerText(), "Play 20 Nov 2026");
    assert.equal(await tv.page.getByText(/S2026|E296/).count(), 0, "no synthetic number on the page");
});
