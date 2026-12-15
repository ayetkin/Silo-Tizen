// The native profile screens, driven by remote keys in Chromium against the fake Silo: choosing,
// unlocking and switching household profiles, and leaving them when the sign-in ends.

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Browser } from "playwright";
import type { ProfileSummary } from "../../src/contracts/v2/wire.ts";
import { fixture } from "../native/support/fakeSilo.ts";
import { pressPin } from "./support/pin.ts";
import { assertSelectLook } from "./support/pressed.ts";
import { assertSignOutDialog } from "./support/signOutDialog.ts";
import { launchBrowser, openTv, readLive, type Tv } from "./support/tv.ts";

const BACK = 10009;
const IME_DONE = 65376;
const KID_PIN = "2468";
const CAP = 0.9685;
const capped = (points: number): string => `${Math.round(points * CAP * 10000) / 10000}px`;

for (const reduced of [false, true]) {
    for (const key of ["profile:p-kid", "add-profile", "change-server", "signout"]) {
        tvTest(`Profiles ${key}: focus, held Select and release (reduced motion: ${reduced})`, async tv => {
            await tv.page.emulateMedia({ reducedMotion: reduced ? "reduce" : "no-preference" });
            await picker(tv);
            const tile = key.startsWith("profile:") || key === "add-profile";
            await assertSelectLook(tv, key, { focusScale: reduced ? 1 : tile ? 1.12 : 1.06,
                heldScale: reduced ? 1 : tile ? 1.12 : 1.06, opacity: tile ? 0.8 : 0.7,
                ...(tile ? { face: key === "add-profile" ? ".profile-add-circle" : ".profile-face" } : {}) });
            if (key === "profile:p-kid") await screenIs(tv, "pin");
            if (key === "add-profile") await screenIs(tv, "profile-create");
            if (key === "signout") await screenIs(tv, "profiles:signout");
            if (key === "change-server") assert.equal(await tv.screen(), "server-selection");
        });
    }
    for (const key of ["create-submit", "create-header-cancel", "shuffle-avatars", "libraries-retry"]) {
        tvTest(`Create Profile ${key}: focus, held Select and release (reduced motion: ${reduced})`, async tv => {
            await tv.page.emulateMedia({ reducedMotion: reduced ? "reduce" : "no-preference" });
            await picker(tv);
            if (key === "libraries-retry") tv.fake.script("/user/libraries", { status: 503 });
            await tv.page.locator('[data-focus="add-profile"]').click();
            await screenIs(tv, "profile-create");
            if (key === "libraries-retry") {
                await tv.page.locator('[data-focus="create-child"]').click();
                await tv.page.locator('[data-focus="create-libraries"]').click();
                await tv.page.locator('[data-focus="libraries-retry"]').waitFor();
            }
            const primary = key === "create-submit";
            if (primary) {
                await tv.page.locator("#create-profile-name").fill("Guest");
                tv.fake.script("/profiles", { status: 409 });
            }
            const avatar = await tv.page.locator('[data-focus="preset:0"] img').getAttribute("src");
            const libraryReads = tv.fake.paths().filter(path => path === "GET /user/libraries").length;
            await assertSelectLook(tv, key, { focusScale: primary ? reduced ? 1 : 1.055 : 1.04,
                heldScale: primary ? reduced ? 1 : 1.055 : 1.04, opacity: primary ? 0.8 : 0.75 });
            if (key.includes("cancel")) await screenIs(tv, "profiles");
            if (primary) {
                await screenIs(tv, "profile-create:alert");
                await shows(tv, "Can't Create Profile");
                assert.equal(tv.fake.paths().filter(path => path === "POST /profiles").length, 1);
            }
            if (key === "shuffle-avatars") assert.notEqual(await tv.page.locator('[data-focus="preset:0"] img').getAttribute("src"), avatar);
            if (key === "libraries-retry") await tv.eventually(async () => tv.fake.paths().filter(path => path === "GET /user/libraries").length === libraryReads + 1, "release retries libraries once");
        });
    }
}

/** MarqueeButtonStyle on tvOS: a focused button fills `Color.siloOnSurface` (#EDEDED) with black ink. */
const APPLE_FOCUSED_BUTTON = ["rgb(237, 237, 237)", "rgb(0, 0, 0)"];

async function focusedButtonColors(tv: Tv, key: string): Promise<string[]> {
    return tv.page.locator(`[data-focus="${key}"]`).evaluate(node => {
        if (!(node instanceof HTMLElement)) throw new Error("footer button missing");
        // The frozen test clock holds the 120ms colour transition at its start. Settle it, then read the focused colours.
        node.style.transition = "none";
        node.blur();
        node.focus();
        const style = getComputedStyle(node);
        return [style.backgroundColor, style.color];
    });
}

tvTest("focused profile footer buttons use Apple's on-surface fill and black ink", async tv => {
    await picker(tv);
    assert.deepEqual(await focusedButtonColors(tv, "change-server"), APPLE_FOCUSED_BUTTON);
    assert.deepEqual(await focusedButtonColors(tv, "signout"), APPLE_FOCUSED_BUTTON);
    tv.fake.passwordChangeRequired = true;
    tv.fake.expireAccessTokens();
    await tv.page.evaluate(() => window.harness.mount());
    await screenIs(tv, "profiles-error");
    assert.deepEqual(await focusedButtonColors(tv, "change-account"), APPLE_FOCUSED_BUTTON, "the reset refusal footer has the same focus fill");
    assert.deepEqual(await focusedButtonColors(tv, "signout"), APPLE_FOCUSED_BUTTON);
});

tvTest("the profile picker uses source-sized circular avatars and centered account chrome", async tv => {
    await tv.page.emulateMedia({ reducedMotion: "reduce" });
    await tv.page.addStyleTag({ content: "* { font-family: SamsungOne; font-weight: 600; }" });
    await picker(tv);
    const geometry = await tv.page.evaluate(() => {
        const avatar = document.querySelector<HTMLElement>('.profile-avatar');
        const grid = document.querySelector<HTMLElement>('.profile-grid');
        const title = document.querySelector<HTMLElement>('.profile-picker-title');
        return { avatars: document.querySelectorAll('.profile-avatar').length, diameter: avatar?.getBoundingClientRect().width,
            columns: grid === null ? [] : getComputedStyle(grid).gridTemplateColumns.split(' '),
            gap: grid === null ? '' : getComputedStyle(grid).columnGap,
            titleSize: title === null ? '' : getComputedStyle(title).fontSize,
            center: title === null ? 0 : title.getBoundingClientRect().x + title.getBoundingClientRect().width / 2,
            font: title === null ? '' : getComputedStyle(title).fontFamily,
            accountWeight: getComputedStyle(document.querySelector('.profile-account')!).fontWeight,
            footerGap: (() => { const buttons = document.querySelectorAll('.profile-footer button'); return buttons[1]!.getBoundingClientRect().left - buttons[0]!.getBoundingClientRect().right; })() };
    });
    assert.equal(geometry.avatars, 2);
    assert.equal(geometry.diameter, 220);
    assert.deepEqual(geometry.columns, ["240px", "240px", "240px"]);
    assert.equal(geometry.gap, "44px");
    assert.equal(geometry.titleSize, capped(64));
    assert.ok(Math.abs(geometry.center - 960) < .02, "the heading is centered within one CSS subpixel");
    assert.equal(geometry.font.startsWith("Inter"), true);
    assert.equal(geometry.accountWeight, "400");
    assert.equal(geometry.footerGap, 20);
    assert.equal(await tv.page.getByText(/^Signed in as /).isVisible(), true);
    assert.equal(await tv.page.getByRole("button", { name: "Change account", exact: true }).isVisible(), true);
    assert.equal(await tv.page.getByRole("button", { name: "Add", exact: true }).isVisible(), true);
});

tvTest("the Change account footer button draws Apple's two-person person.2 glyph", async tv => {
    const footerIcons = (): Promise<(string | null | undefined)[]> => tv.page.evaluate(() => [...document.querySelectorAll(".profile-footer button")].map(button => button.querySelector("svg path")?.getAttribute("d")));
    // The path alone could be hidden or unpainted: the icon must have a box inside its button and a visible stroke in the label's ink.
    const footerIconPaint = (): Promise<unknown[]> => tv.page.evaluate(() => [...document.querySelectorAll(".profile-footer button")].map(button => {
        const icon = button.querySelector("svg");
        if (icon === null) return "no icon";
        const box = icon.getBoundingClientRect();
        const frame = button.getBoundingClientRect();
        const style = getComputedStyle(icon);
        return {
            sized: box.width > 0 && box.height > 0,
            inside: box.left >= frame.left && box.right <= frame.right && box.top >= frame.top && box.bottom <= frame.bottom,
            shown: style.display !== "none" && style.visibility === "visible" && style.opacity === "1",
            // A filled glyph (Sign out) is inked by its path's fill, a line glyph by the stroke.
            inked: (icon.classList.contains("skyline-menu-icon-filled") ? getComputedStyle(icon.querySelector("path") ?? icon).fill : style.stroke) === getComputedStyle(button).color && !/^(none|transparent|rgba\(.*, 0\))$/.test(style.stroke === "none" ? getComputedStyle(icon.querySelector("path") ?? icon).fill : style.stroke),
        };
    }));
    const painted = { sized: true, inside: true, shown: true, inked: true };
    const expected = [
        "M8 3A4 4 0 1 1 8 11 4 4 0 0 1 8 3ZM1 22V18C1 12 15 12 15 18V22M18 4A4 4 0 0 1 18 12M19 15C23 15 23 19 23 22",
        // rectangle.portrait.and.arrow.forward: a closed rounded box with a gap for its arrow.
        "M18.52 8.6V3.97A4.64 4.64 0 0 0 13.87 -.67H2.02A4.64 4.64 0 0 0 -2.63 3.97V20.03A4.64 4.64 0 0 0 2.02 24.67H13.87A4.64 4.64 0 0 0 18.52 20.03V15.37H15.79V20.09A2 2 0 0 1 13.79 22.09H2.08A2 2 0 0 1 .07 20.09V3.91A2 2 0 0 1 2.08 1.91H13.79A2 2 0 0 1 15.79 3.91V8.6Z",
    ];
    await picker(tv);
    assert.deepEqual(await footerIcons(), expected, "Change account shows two people, not a server stack; Sign out shows Apple's box and arrow");
    assert.deepEqual(await footerIconPaint(), [painted, painted], "both footer icons are drawn inside their buttons");
    tv.fake.passwordChangeRequired = true;
    tv.fake.expireAccessTokens();
    await tv.page.evaluate(() => window.harness.mount());
    await screenIs(tv, "profiles-error");
    assert.deepEqual(await footerIcons(), expected, "the reset refusal reuses the picker's footer");
    assert.deepEqual(await footerIconPaint(), [painted, painted], "the reset refusal draws both footer icons");
    assert.equal(await tv.focused(), "change-account");
});

tvTest("profile rows stay still when focus moves on Who's watching", async tv => {
    await tv.page.emulateMedia({ reducedMotion: "reduce" });
    tv.fake.profiles = { ...tv.fake.profiles, items: Array.from({ length: 6 }, (_, index) => profile(`p-${index}`, `Profile ${index}`)) };
    await picker(tv);
    const rows = () => readLive(tv, () => {
        const first = document.querySelector<HTMLElement>('[data-focus="profile:p-0"]');
        const add = document.querySelector<HTMLElement>('[data-focus="add-profile"]');
        if (first === null || add === null) return null;
        return {
            first: first.getBoundingClientRect().y,
            add: add.getBoundingClientRect().y,
            firstHeight: first.offsetHeight,
            addHeight: add.offsetHeight,
        };
    }, undefined, value => value.first > 0 && value.add > value.first, "settled profile rows");
    const before = await rows();
    assert.equal(await tv.focused(), "profile:p-0");
    await tv.page.keyboard.press("ArrowDown");
    assert.equal(await tv.focused(), "add-profile");
    const after = await rows();
    assert.ok(Math.abs(after.first - before.first) < 0.5, `the first row moved ${after.first - before.first}`);
    assert.ok(Math.abs(after.add - before.add) < 0.5, `the second row moved ${after.add - before.add}`);
    assert.ok(Math.abs(after.firstHeight - after.addHeight) < 1, `focused tile ${after.addHeight}px, other tile ${after.firstHeight}px`);
});

tvTest("a focused profile tile follows ProfileTile: the name drops by an offset and the ring sits behind the badges", async tv => {
    await picker(tv);
    const read = (): Promise<{ readonly titleY: number; readonly gridHeight: number }> => tv.page.evaluate(() => ({
        titleY: document.querySelector(".profile-picker-title")!.getBoundingClientRect().y,
        gridHeight: document.querySelector<HTMLElement>(".profile-grid")!.offsetHeight,
    }));
    await tv.page.locator('[data-focus="change-server"]').focus();
    const unfocused = await read();
    await tv.page.locator('[data-focus="profile:p-owner"]').focus();
    await tv.page.keyboard.press("ArrowRight");
    assert.equal(await tv.focused(), "profile:p-kid", "focus moves to the next profile");
    const focused = await read();
    assert.equal(focused.gridHeight, unfocused.gridHeight, "a focused tile does not grow the grid");
    assert.ok(Math.abs(focused.titleY - unfocused.titleY) < 0.5, `the picker moved ${focused.titleY - unfocused.titleY}px`);
    const tile = await tv.page.locator('[data-focus="profile:p-kid"]').evaluate(node => {
        if (!(node instanceof HTMLElement)) throw new Error("tile missing");
        const face = node.querySelector(".profile-face")!;
        const name = node.querySelector<HTMLElement>(".profile-name")!;
        const kids = node.querySelector(".profile-child")!;
        const lock = node.querySelector(".profile-lock")!;
        // The frozen test clock holds transitions at their start. Settle the name, then read it.
        name.style.transition = "none";
        node.blur();
        node.focus();
        const ring = getComputedStyle(face, "::after");
        // Hit testing follows paint order: 9 px left of the face lies inside the ring at either scale, and lands on the
        // face (its ::after) only while the ring paints above the picker's background.
        const box = face.getBoundingClientRect();
        const ringHit = document.elementFromPoint(box.left - 9, box.top + box.height / 2) === face;
        const glyph = getComputedStyle(lock, "::before");
        return {
            label: node.getAttribute("aria-label"),
            drop: getComputedStyle(name).transform,
            nameColor: getComputedStyle(name).color,
            ring: [ring.zIndex, ring.borderTopColor, ring.opacity, ringHit],
            kids: [getComputedStyle(kids).height, getComputedStyle(kids).fontWeight, getComputedStyle(kids).borderRadius],
            lock: [getComputedStyle(lock).backgroundColor, glyph.left, glyph.top, glyph.width, glyph.height, glyph.backgroundColor],
        };
    });
    assert.equal(tile.label, "Kid, PIN protected, Kids profile");
    assert.equal(tile.drop, "matrix(1, 0, 0, 1, 0, 18)");
    assert.equal(tile.nameColor, "rgb(237, 237, 237)");
    assert.deepEqual(tile.ring, ["-1", "rgb(237, 237, 237)", "1", true]);
    assert.deepEqual(tile.kids, ["36px", "800", "18px"]);
    assert.deepEqual(tile.lock, ["rgb(28, 28, 30)", "19px", "27px", "18px", "13px", "rgba(237, 237, 237, 0.75)"]);
    assert.equal(await tv.page.locator('[data-focus="add-profile"] .profile-name').textContent(), "Add");
    // Reduced motion drops the focus transform, so only the face's own stacking context keeps the ring painted.
    await tv.page.emulateMedia({ reducedMotion: "reduce" });
    const reducedRingHit = await tv.page.locator('[data-focus="profile:p-kid"] .profile-face').evaluate(face => {
        const box = face.getBoundingClientRect();
        const ring = getComputedStyle(face, "::after");
        // Hit testing ignores opacity, so the ring's paint is read as well.
        return [getComputedStyle(face).transform, ring.opacity, ring.borderTopColor, ring.borderTopWidth, document.elementFromPoint(box.left - 9, box.top + box.height / 2) === face];
    });
    assert.deepEqual(reducedRingHit, ["none", "1", "rgb(237, 237, 237)", "6px", true], "the ring stays visible without the focus scale");
});

let browser: Browser;
before(async () => {
    browser = await launchBrowser();
});
after(async () => {
    await browser.close();
});

function tvTest(name: string, body: (tv: Tv) => Promise<void>): void {
    test(name, async () => {
        const tv = await openTv(browser, { profiles: true });
        try {
            await body(tv);
            assert.deepEqual(tv.console, [], "the page logs nothing");
        } finally {
            await tv.page.context().close();
        }
    });
}

async function shows(tv: Tv, text: string): Promise<void> {
    await tv.page.getByText(text).first().waitFor();
}

async function screenIs(tv: Tv, name: string): Promise<void> {
    await tv.page.locator(`[data-screen="${name}"]`).waitFor();
}

/** Connects and approves a code; the profile screens start once sign-in hands off. */
async function signIn(tv: Tv): Promise<void> {
    await tv.page.fill("#signin-address", "silo.example.test");
    // The TV keyboard's Done moves from the address to Connect; Down reaches Advanced options.
    await tv.remote(IME_DONE);
    await tv.page.keyboard.press("Enter");
    await screenIs(tv, "code");
    const code = [...tv.fake.devices.keys()].pop();
    assert.ok(code !== undefined);
    tv.fake.approve(code);
    await tv.jump(5000);
    // "Signed in as …" holds for a second before sign-in moves on.
    await tv.jump(1000);
}

async function picker(tv: Tv): Promise<void> {
    await signIn(tv);
    await screenIs(tv, "profiles");
}

function handed(tv: Tv): Promise<{ readonly id: string; readonly generation: number }[]> {
    return tv.page.evaluate(() => window.harness.profiles);
}

async function handedCount(tv: Tv, count: number): Promise<void> {
    await tv.eventually(async () => (await handed(tv)).length === count, `${count} profile handoffs`);
}

function pinChecks(tv: Tv): number {
    return tv.fake.paths().filter((path) => path === "POST /profiles/p-kid/verify-pin").length;
}

/** Presses each digit's on-screen key; the fourth digit sends the PIN. */
async function enterPin(tv: Tv, pin: string): Promise<void> {
    assert.equal(await tv.screen(), "pin");
    await pressPin(tv.page, pin);
}

async function openKid(tv: Tv): Promise<void> {
    await tv.page.keyboard.press("ArrowRight");
    assert.equal(await tv.focused(), "profile:p-kid");
    await tv.page.keyboard.press("Enter");
    await screenIs(tv, "pin");
}

function profile(id: string, name: string): Record<string, unknown> {
    const items = fixture("list_profiles_ok").items;
    const owner: unknown = Array.isArray(items) ? items[0] : undefined;
    if (typeof owner !== "object" || owner === null) {
        throw new Error("the fixture has no profile");
    }
    return { ...owner, id, name, has_pin: false, is_primary: false };
}

tvTest("long profile names use a single line and retain distinct accessible names", async (tv) => {
    const names = ["Alexandra Elizabeth Smith", "Alexandra Elizabeth Jones"];
    tv.fake.profiles = { ...tv.fake.profiles, items: names.map((name, index) => profile(`long-${index}`, name)) };
    await picker(tv);
    const geometry = await tv.page.locator('[data-focus^="profile:"] .profile-name').evaluateAll((nodes) => nodes.map((node) => ({
        height: node.clientHeight,
        fullHeight: node.scrollHeight,
        width: node.clientWidth,
        fullWidth: node.scrollWidth,
        overflow: getComputedStyle(node).overflow,
        textOverflow: getComputedStyle(node).textOverflow,
    })));
    assert.equal(geometry.length, 2);
    for (const name of geometry) {
        assert.ok(name.fullHeight <= name.height, "the name stays on one line");
        assert.equal(name.textOverflow, "ellipsis");
    }
    for (const name of names) assert.equal(await tv.page.getByRole("button", { name, exact: true }).isVisible(), true);
    await tv.page.keyboard.press("ArrowRight");
    assert.equal(await tv.focused(), "profile:long-1");
});

tvTest("a profile without a PIN is chosen with the remote and handed to browse; Back on the first choice reaches the app", async (tv) => {
    const list = tv.fake.hold("/profiles");
    await signIn(tv);
    await screenIs(tv, "profiles-loading");
    assert.equal(await tv.focused(), "profiles-loading", "the loading screen has a focus target");
    assert.equal(await tv.page.locator('[data-focus="signout"]').count(), 0);
    assert.equal(await tv.page.getByText("Who's watching?", { exact: true }).count(), 0);
    await shows(tv, "Loading profiles...");
    const profileWordmark = await tv.page.locator(".profile-loading-wordmark").evaluate(node => {
        const img = node instanceof HTMLImageElement ? node : null;
        return { visible: img !== null && img.offsetParent !== null, src: img?.getAttribute("src"), loaded: img !== null && img.complete && img.naturalWidth > 0 };
    });
    assert.deepEqual(profileWordmark, { visible: true, src: "img/auger-wordmark.png", loaded: true });
    assert.equal(await tv.page.locator(".profile-loading-wordmark").isVisible(), true);
    list.release();
    await screenIs(tv, "profiles");
    await shows(tv, "Who's watching?");
    assert.equal(await tv.focused(), "profile:p-owner");
    await tv.page.keyboard.press("ArrowRight");
    assert.equal(await tv.focused(), "profile:p-kid");
    await tv.page.keyboard.press("ArrowRight");
    assert.equal(await tv.focused(), "add-profile");
    await tv.page.keyboard.press("ArrowRight");
    assert.equal(await tv.focused(), "add-profile", "focus stops at the row's end");
    await tv.page.keyboard.press("ArrowDown");
    assert.equal(await tv.focused(), "signout");
    await tv.remote(38);
    assert.equal(await tv.focused(), "add-profile", "Up (including remote hardware Up) returns to the originating tile");
    await tv.page.keyboard.press("ArrowLeft");
    await tv.page.keyboard.press("ArrowLeft");
    assert.equal(await tv.focused(), "profile:p-owner");
    await tv.remote(BACK);
    assert.equal(await tv.page.evaluate(() => window.harness.lastKeyPrevented), false, "no profile to go back to: the app handles Back");

    await tv.page.keyboard.press("Enter");
    await handedCount(tv, 1);
    assert.equal((await handed(tv))[0]?.id, "p-owner");
    assert.equal(await tv.screen(), "browse");
    assert.equal(await tv.page.locator("[data-screen]").count(), 1, "the profile screens are gone");
    assert.equal(await tv.page.evaluate(() => window.harness.probe()), "painted");
    const probe = tv.fake.requests.filter((request) => request.path === "/catalog/probe").pop();
    assert.equal(probe?.headers["x-profile-id"], "p-owner");
});

tvTest("a large household wraps into rows that Up and Down move between", async (tv) => {
    const names = ["Ann", "Ben", "Cat", "Dan", "Eve", "Fay", "Gus"];
    tv.fake.profiles = { ...tv.fake.profiles, items: names.map((name, index) => profile(`p-${index + 1}`, name)) };
    await picker(tv);
    assert.equal(await tv.focused(), "profile:p-1");
    await tv.page.keyboard.press("ArrowRight");
    await tv.page.keyboard.press("ArrowDown");
    assert.equal(await tv.focused(), "add-profile", "Down keeps the column where the next row has one");
    await tv.page.keyboard.press("ArrowLeft");
    assert.equal(await tv.focused(), "profile:p-7");
    await tv.page.keyboard.press("ArrowLeft");
    assert.equal(await tv.focused(), "profile:p-7", "Left does not wrap to the row above");
    await tv.page.keyboard.press("ArrowDown");
    assert.equal(await tv.focused(), "change-server");
    await tv.page.keyboard.press("ArrowUp");
    await tv.page.keyboard.press("ArrowUp");
    assert.equal(await tv.focused(), "profile:p-1");
});

tvTest("wrong PINs are reported, never kept or resent, and the right PIN unlocks the profile", async (tv) => {
    await tv.page.evaluate(() => {
        window.harness.storage.setItem("silo.native.deviceId", "01232468-89ab-4cde-8fab-0123456789ab");
    });
    await picker(tv);
    const deviceIdBeforePin = await tv.page.evaluate(() => window.harness.storage.getItem("silo.native.deviceId"));
    assert.equal(deviceIdBeforePin, "01232468-89ab-4cde-8fab-0123456789ab", "sign-in retains the synthetic install identity containing the PIN digits");
    await openKid(tv);
    await tv.page.getByRole("heading", { name: "Kid", exact: true }).waitFor();
    await pressPin(tv.page, "000");
    assert.equal(pinChecks(tv), 0, "nothing is sent before the fourth digit");

    await pressPin(tv.page, "0");
    await shows(tv, "Wrong PIN. Try again.");
    assert.equal(await tv.focused(), "0", "an asynchronous error does not move focus");
    assert.equal(await tv.page.locator(".pin-dot-filled").count(), 4, "the dots show the rejection in red");
    assert.equal(await tv.page.locator(".pin-dots-error").count(), 1);
    assert.equal(await tv.page.locator(".signin-shake").count(), 1);
    assert.equal(pinChecks(tv), 1);
    await pressPin(tv.page, "1");
    assert.equal(await tv.page.locator(".pin-dots-error").count(), 0, "a new digit ends the red dots");
    assert.equal(await tv.page.locator(".pin-dot-filled").count(), 1, "the entry starts again");
    await tv.page.keyboard.press("Escape");

    await enterPin(tv, KID_PIN);
    await handedCount(tv, 1);
    assert.equal((await handed(tv))[0]?.id, "p-kid");
    assert.equal(pinChecks(tv), 2, "each PIN is sent once");
    assert.equal(await tv.page.evaluate(() => window.harness.probe()), "painted");
    const probe = tv.fake.requests.filter((request) => request.path === "/catalog/probe").pop();
    assert.equal(probe?.headers["x-profile-id"], "p-kid");
    assert.ok(probe?.headers["x-profile-token"]?.startsWith("pvt-"), "the proof goes with the profile");

    const kept = await tv.page.evaluate(() => {
        return {
            dom: document.documentElement.outerHTML,
            publicEntries: [...window.harness.storage.items],
            protectedValues: [...(window.harness.keyManager?.items.values() ?? [])],
        };
    });
    assert.equal(kept.publicEntries.find(([key]) => key === "silo.native.deviceId")?.[1], deviceIdBeforePin, "unlock leaves the public device ID unchanged");
    const stored = [
        ...kept.publicEntries.filter(([key]) => key !== "silo.native.deviceId").map(([, value]) => value),
        ...kept.protectedValues,
    ].join("\n");
    assert.ok(!kept.dom.includes(KID_PIN) && !stored.includes(KID_PIN), "the PIN stays nowhere except the unchanged public device ID's coincidental digits");
    const allStored = [...kept.publicEntries.map(([, value]) => value), ...kept.protectedValues].join("\n");
    assert.ok(!allStored.includes("pvt-"), "the PIN proof is kept in memory only");
});

tvTest("a lockout's Retry-After is shown and honored without sending checks, then the PIN works", async (tv) => {
    await picker(tv);
    await openKid(tv);
    for (let attempt = 1; attempt <= 5; attempt++) {
        await enterPin(tv, "0000");
        await shows(tv, "Wrong PIN. Try again.");
        assert.equal(pinChecks(tv), attempt);
        assert.equal(await tv.focused(), "0");
    }
    await enterPin(tv, KID_PIN);
    await shows(tv, "Too many incorrect PINs. Try again in 5 minutes.");
    assert.equal(pinChecks(tv), 6);

    await tv.jump(240 * 1000);
    await enterPin(tv, KID_PIN);
    await shows(tv, "Too many incorrect PINs. Try again in 1 minute.");
    assert.equal(pinChecks(tv), 6, "no check is sent while locked");

    await tv.jump(60 * 1000);
    await enterPin(tv, KID_PIN);
    await handedCount(tv, 1);
    assert.equal(pinChecks(tv), 7);
});

tvTest("a PIN check with no answer, or a busy server, asks for the PIN again instead of resending it", async (tv) => {
    await picker(tv);
    await openKid(tv);
    tv.fake.dropNextAnswer("/profiles/p-kid/verify-pin");
    await enterPin(tv, KID_PIN);
    await shows(tv, "No answer from the server. Check the TV's internet connection, then enter the PIN again.");
    assert.equal(pinChecks(tv), 1);
    tv.fake.script("/profiles/p-kid/verify-pin", { status: 503, headers: { "Content-Type": "application/problem+json", "Retry-After": "30" }, body: fixture("rate_limited") });
    await enterPin(tv, KID_PIN);
    await shows(tv, "The server is busy. Wait 30 seconds, then enter the PIN again.");
    assert.equal(pinChecks(tv), 2);
    assert.equal((await handed(tv)).length, 0);
});

tvTest("focus stays on the pad while a PIN is checked and after the answer, and Cancel then leaves", async tv => {
    await picker(tv);
    await openKid(tv);
    const check = tv.fake.hold("/profiles/p-kid/verify-pin", true);
    await enterPin(tv, "0000");
    await tv.page.locator(".pin-status .marquee-spinner").waitFor();
    await tv.page.keyboard.press("ArrowRight");
    assert.equal(await tv.focused(), "delete", "the keys stay focusable while the PIN is checked");
    check.release();
    await shows(tv, "Wrong PIN. Try again.");
    assert.equal(await tv.focused(), "delete", "the answer does not move focus");
    await tv.page.keyboard.press("ArrowDown");
    assert.equal(await tv.focused(), "cancel");
    await tv.page.keyboard.press("Enter");
    await screenIs(tv, "profiles");
    assert.equal(await tv.focused(), "profile:p-kid", "focus returns to the profile it left");
    assert.equal(pinChecks(tv), 1);
});

tvTest("Back, Cancel and further digits wait while a PIN is checked, then the answer unlocks the profile", async tv => {
    await picker(tv);
    await openKid(tv);
    const check = tv.fake.hold("/profiles/p-kid/verify-pin", true);
    await enterPin(tv, KID_PIN);
    await tv.page.locator(".pin-status .marquee-spinner").waitFor();
    await pressPin(tv.page, "9");
    await tv.remote(BACK);
    await tv.page.locator('[data-focus="cancel"]').click();
    assert.equal(await tv.screen(), "pin", "the PIN prompt stays until the server answers");
    assert.equal(await tv.page.locator(".pin-dot-filled").count(), 4);
    assert.equal(pinChecks(tv), 1, "nothing more is sent while a check is out");
    check.release();
    await handedCount(tv, 1);
    assert.deepEqual((await handed(tv)).map((entry) => entry.id), ["p-kid"]);
    assert.equal(await tv.page.evaluate(() => window.harness.probe()), "painted");
});

tvTest("switching ends the old profile's work before the PIN, its late answers never paint, and Back keeps the root picker", async (tv) => {
    await picker(tv);
    await tv.page.keyboard.press("Enter");
    await handedCount(tv, 1);
    const read = tv.fake.hold("/catalog/probe", true);
    const late = tv.page.evaluate(() => window.harness.probe());
    await tv.eventually(async () => tv.fake.paths().includes("GET /catalog/probe"), "the owner's read to start");

    await tv.page.evaluate(() => window.harness.switchProfile());
    await screenIs(tv, "profiles");
    assert.equal(await tv.focused(), "profile:p-owner", "the current profile is focused");
    assert.equal(await tv.page.evaluate(() => window.harness.profileEnded(0)), false, "opening the picker alone changes nothing");
    await openKid(tv);
    assert.equal(await tv.page.evaluate(() => window.harness.profileEnded(0)), true, "the owner stops acting as soon as the switch starts");
    read.release();
    assert.notEqual(await late, "painted");
    assert.equal(await tv.page.locator("#browse-probe").count(), 0, "the owner's late answer paints nothing");

    await enterPin(tv, KID_PIN);
    await handedCount(tv, 2);
    const [owner, kid] = await handed(tv);
    assert.equal(kid?.id, "p-kid");
    assert.ok(owner !== undefined && kid !== undefined && kid.generation > owner.generation);

    await tv.page.evaluate(() => window.harness.switchProfile());
    await screenIs(tv, "profiles");
    assert.equal(await tv.focused(), "profile:p-kid");
    await tv.remote(BACK);
    await screenIs(tv, "profiles");
    assert.equal((await handed(tv)).length, 2, "root Back never hands the old profile back to Browse");
    assert.equal(await tv.page.evaluate(() => window.harness.profileEnded(1)), false);
    assert.equal(pinChecks(tv), 1, "Back asked for no PIN");
});

tvTest("a changed PIN ends the profile's proof; the TV asks for the new PIN and refuses the old one", async (tv) => {
    await picker(tv);
    await openKid(tv);
    await enterPin(tv, KID_PIN);
    await handedCount(tv, 1);
    tv.fake.changePin("p-kid", "1357");
    assert.notEqual(await tv.page.evaluate(() => window.harness.probe()), "painted");
    await screenIs(tv, "pin");
    await shows(tv, "The PIN for this profile changed, or its unlock ended. Enter the PIN again.");
    assert.equal(await tv.page.evaluate(() => window.harness.profileEnded(0)), true);
    assert.equal(await tv.page.locator('[data-screen="browse"]').count(), 0, "the profile's content is gone");

    await enterPin(tv, KID_PIN);
    await shows(tv, "Wrong PIN. Try again.");
    await enterPin(tv, "1357");
    await handedCount(tv, 2);
    assert.equal(await tv.page.evaluate(() => window.harness.probe()), "painted");
});

const SIGN_OUT_TITLE = "Sign out of laura on this server?";
/** Apple tvOS last-account sign-out (`signOutMessage`), with this TV in place of Apple TV. */
const SIGN_OUT_REMOVES_SERVER = "This account's profiles and settings leave this TV, and this server will be removed from it.";
const SIGN_OUT_KEEPS_SERVER = "This account's profiles and settings leave this TV. The server stays saved, so you can sign in again.";

tvTest("Sign out on Who's watching asks with Apple's copy, and Cancel or Back returns to Sign out", async (tv) => {
    await picker(tv);
    await tv.page.keyboard.press("ArrowDown");
    await tv.page.keyboard.press("ArrowRight");
    assert.equal(await tv.focused(), "signout");
    await tv.page.keyboard.press("Enter");
    await screenIs(tv, "profiles:signout");
    await tv.page.getByRole("heading", { name: SIGN_OUT_TITLE }).waitFor();
    await tv.page.getByText(SIGN_OUT_REMOVES_SERVER, { exact: true }).waitFor();
    assert.equal(await tv.focused(), "cancel-signout");
    await assertSignOutDialog(tv.page, SIGN_OUT_TITLE);
    assert.equal(await tv.page.locator('[data-screen="profiles:signout"] .profile-picker-title').textContent(), "Who's watching?", "the picker stays under the dialog");
    await tv.page.keyboard.press("ArrowRight");
    assert.equal(await tv.focused(), "confirm-signout");
    await tv.page.keyboard.press("ArrowLeft");
    assert.equal(await tv.focused(), "cancel-signout", "focus stays inside the dialog");
    assert.equal(tv.fake.revokedSessions.size, 0, "opening the confirmation does not sign out");

    await tv.page.keyboard.press("Enter");
    await screenIs(tv, "profiles");
    assert.equal(await tv.focused(), "signout");
    assert.equal(tv.fake.revokedSessions.size, 0);

    await tv.page.keyboard.press("Enter");
    await screenIs(tv, "profiles:signout");
    await tv.remote(BACK);
    await screenIs(tv, "profiles");
    assert.equal(await tv.focused(), "signout");
    assert.equal(tv.fake.revokedSessions.size, 0, "Back dismisses the confirmation");

    await tv.page.keyboard.press("Enter");
    await tv.page.keyboard.press("ArrowRight");
    assert.equal(await tv.focused(), "confirm-signout");
    await tv.page.keyboard.press("Enter");
    await screenIs(tv, "entry");
    await shows(tv, "Signed out on this TV.");
    assert.equal(tv.fake.revokedSessions.size, 1);
    assert.equal((await handed(tv)).length, 0);
});

tvTest("Sign out on Who's watching keeps the server when another account on it remains", async (tv) => {
    await picker(tv);
    await tv.page.evaluate(() => {
        const storage = window.harness.storage;
        const saved = JSON.parse(storage.getItem("silo.native.accounts.v1") ?? "null") as { accounts: Record<string, unknown>[] };
        const first = saved.accounts[0];
        if (first === undefined) throw new Error("signed-in account required");
        saved.accounts.push({ ...first, id: "other-account", accountId: "other-account", username: "Other" });
        storage.setItem("silo.native.accounts.v1", JSON.stringify(saved));
    });
    await tv.page.keyboard.press("ArrowDown");
    await tv.page.keyboard.press("ArrowRight");
    assert.equal(await tv.focused(), "signout");
    await tv.page.keyboard.press("Enter");
    await screenIs(tv, "profiles:signout");
    await tv.page.getByRole("heading", { name: SIGN_OUT_TITLE }).waitFor();
    await tv.page.getByText(SIGN_OUT_KEEPS_SERVER, { exact: true }).waitFor();
    assert.equal(await tv.page.getByText(SIGN_OUT_REMOVES_SERVER, { exact: true }).count(), 0);
    assert.equal(await tv.focused(), "cancel-signout");
    assert.equal(tv.fake.revokedSessions.size, 0, "opening the confirmation does not sign out");
});

tvTest("Sign out revokes the session and clears the TV; signing out while profiles load paints nothing late", async (tv) => {
    const list = tv.fake.hold("/profiles", true);
    await signIn(tv);
    await screenIs(tv, "profiles-loading");
    await tv.page.evaluate(() => window.harness.profileController?.signOut());
    await screenIs(tv, "entry");
    await shows(tv, "Signed out on this TV.");
    list.release();
    await tv.jump(0);
    assert.equal(await tv.screen(), "entry", "the late profile list is ignored");
    assert.deepEqual(await tv.page.evaluate(() => window.harness.signedOut), [{ storage: "cleared", server: "revoked" }]);
    assert.equal(tv.fake.revokedSessions.size, 1);
    assert.equal(await tv.page.evaluate(() => window.harness.keyManager?.items.size), 0);

    await picker(tv);
    await tv.page.keyboard.press("ArrowDown");
    await tv.page.keyboard.press("ArrowRight");
    assert.equal(await tv.focused(), "signout");
    await tv.page.keyboard.press("Enter");
    await screenIs(tv, "profiles:signout");
    await tv.page.keyboard.press("ArrowRight");
    await tv.page.keyboard.press("Enter");
    await screenIs(tv, "entry");
    assert.equal(tv.fake.revokedSessions.size, 2);
    assert.equal((await handed(tv)).length, 0);
});

tvTest("a routed session expiry abandons a launch choice still being saved", async (tv) => {
    await tv.page.evaluate(() => { window.harness.routesExpiry = true; });
    await picker(tv);
    await tv.page.locator('[data-focus="profile:p-kid"]').click();
    await screenIs(tv, "pin");
    await enterPin(tv, KID_PIN);
    await screenIs(tv, "remember-profile");
    await tv.page.evaluate(() => { window.harness.saveHold = window.harness.keyManager?.holdSaves(); });
    await tv.page.locator('[data-focus="remember"]').click();
    await screenIs(tv, "remember-saving");
    await tv.eventually(async () => (await tv.page.evaluate(() => window.harness.saveHold?.waiting())) === 1, "the unlock to be saved");
    tv.fake.revokeAllSessions();
    tv.fake.expireAccessTokens();
    await tv.page.evaluate(() => window.harness.expire());
    await tv.eventually(async () => await tv.page.evaluate(() => window.harness.expiries) === 1, "the app is told once");
    await tv.page.evaluate(() => window.harness.saveHold?.release());
    await tv.jump(0);
    assert.equal(await tv.screen(), "remember-saving", "the save's answer paints nothing once the app routes the expiry");
    assert.equal((await handed(tv)).length, 0);
});

tvTest("a profile list failure shows the shared error view above the Change account and Sign out footer", async (tv) => {
    tv.fake.script("/profiles", { status: 500 });
    await signIn(tv);
    await screenIs(tv, "profiles-error");
    await shows(tv, "Something went wrong");
    await shows(tv, "The server ran into a problem. Try again in a moment.");
    assert.equal(await tv.focused(), "retry");
    assert.equal(await tv.page.locator('[data-focus="retry"]').innerText(), "Try Again");
    await tv.page.keyboard.press("ArrowDown");
    assert.equal(await tv.focused(), "change-account");
    await tv.page.keyboard.press("ArrowRight");
    assert.equal(await tv.focused(), "signout");
    await tv.page.keyboard.press("Enter");
    await screenIs(tv, "profiles:signout");
    await tv.page.keyboard.press("Enter");
    await screenIs(tv, "profiles-error");
    assert.equal(await tv.focused(), "signout", "Cancel returns to Sign out on the error screen");
    await tv.page.keyboard.press("ArrowLeft");
    assert.equal(await tv.focused(), "change-account");
    await tv.page.keyboard.press("Enter");
    assert.equal(await tv.page.locator('[data-screen="server-selection"]').count(), 1);
    assert.equal(tv.fake.revokedSessions.size, 0);
});

tvTest("a 404 failure on profile loading shows Not found with Try Again above the footer and remote Up returns to Retry", async (tv) => {
    tv.fake.script("/profiles", { status: 404 });
    await signIn(tv);
    await screenIs(tv, "profiles-error");
    await shows(tv, "Not found");
    assert.equal(await tv.focused(), "retry");
    assert.equal(await tv.page.locator('[data-focus="retry"]').innerText(), "Try Again");
    await tv.page.keyboard.press("ArrowDown");
    assert.equal(await tv.focused(), "change-account");
    await tv.remote(38);
    assert.equal(await tv.focused(), "retry");
});

tvTest("an expired sign-in ends the profile and leads back to sign-in", async (tv) => {
    await picker(tv);
    await tv.page.keyboard.press("Enter");
    await handedCount(tv, 1);
    tv.fake.revokeAllSessions();
    tv.fake.expireAccessTokens();
    assert.notEqual(await tv.page.evaluate(() => window.harness.probe()), "painted");
    await screenIs(tv, "expired");
    await shows(tv, "Your sign-in on this TV ended. Sign in again to continue.");
    assert.equal(await tv.page.evaluate(() => window.harness.profileEnded(0)), true);
    assert.equal(await tv.focused(), "signin");
    assert.equal(await tv.page.evaluate(() => window.harness.keyManager?.items.size), 0);
    await tv.page.keyboard.press("Enter");
    await screenIs(tv, "entry");
    await shows(tv, "Signed out on this TV.");
    assert.equal(await tv.page.evaluate(() => window.harness.signedOut[0]?.storage), "cleared");
});

tvTest("signing out keeps a recoverable status focus without sending logout twice", async (tv) => {
    await picker(tv);
    const logout = tv.fake.hold("/auth/logout");
    await tv.page.keyboard.press("ArrowDown");
    await tv.page.keyboard.press("ArrowRight");
    await tv.page.keyboard.press("Enter");
    await screenIs(tv, "profiles:signout");
    await tv.page.keyboard.press("ArrowRight");
    await tv.page.keyboard.press("Enter");
    await screenIs(tv, "signing-out");
    assert.equal(await tv.focused(), "signing-out");
    await tv.page.keyboard.press("ArrowDown");
    await tv.page.keyboard.press("ArrowUp");
    await tv.page.keyboard.press("Enter");
    assert.equal(await tv.focused(), "signing-out");
    assert.equal(tv.fake.paths().filter((path) => path === "POST /auth/logout").length, 1);
    logout.release();
    await screenIs(tv, "entry");
});

tvTest("Sign in again waits for a queued credential clear before leaving profiles", async (tv) => {
    await picker(tv);
    await tv.page.keyboard.press("Enter");
    await handedCount(tv, 1);
    await tv.page.evaluate(() => {
        const { keyManager, server } = window.harness;
        if (keyManager === undefined || server === undefined) {
            throw new Error("protected signed-in session required");
        }
        window.harness.saveHold = keyManager.holdSaves();
        void server.session.refresh();
    });
    await tv.eventually(async () => (await tv.page.evaluate(() => window.harness.saveHold?.waiting())) === 1, "rotation storage to start");
    await tv.page.evaluate(() => { void window.harness.server?.session.logout(); });
    await screenIs(tv, "expired");
    await tv.page.keyboard.press("Enter");
    assert.equal(await tv.page.evaluate(() => window.harness.signedOut.length), 0, "handoff must wait for the older local clear");
    assert.equal(await tv.page.evaluate(() => window.harness.discoveryRequests), 1);
    await tv.page.evaluate(() => window.harness.saveHold?.release());
    await screenIs(tv, "entry");
    assert.equal(await tv.page.evaluate(() => window.harness.keyManager?.items.size), 0);
    assert.equal(await tv.page.evaluate(() => window.harness.signedOut[0]?.storage), "cleared");
    assert.equal(await tv.page.evaluate(() => window.harness.handoffs.length), 1, "no automatic restore");
});

tvTest("an expired account whose credential cannot be cleared reaches sign-in with the warning", async (tv) => {
    await picker(tv);
    await tv.page.keyboard.press("Enter");
    await handedCount(tv, 1);
    await tv.page.evaluate(() => {
        const { keyManager, storage } = window.harness;
        if (keyManager === undefined) { throw new Error("protected storage required"); }
        keyManager.failRemove = true;
        storage.failSet = true;
    });
    tv.fake.revokeAllSessions();
    tv.fake.expireAccessTokens();
    await tv.page.evaluate(() => window.harness.probe());
    await screenIs(tv, "expired");
    await tv.page.keyboard.press("Enter");
    await tv.eventually(async () => (await tv.page.evaluate(() => window.harness.signedOut.length)) === 1, "the sign-out handoff");
    assert.equal(await tv.page.evaluate(() => window.harness.signedOut[0]?.storage), "failed");
    await screenIs(tv, "entry");
    await shows(tv, "If that account appears after the app restarts, sign out of it.");
    assert.equal(await tv.page.evaluate(() => window.harness.discoveryRequests), 1, "failed cleanup never reconnects automatically");
});

tvTest("an authority callback destroyed by an earlier listener cannot replace its successor", async (tv) => {
    await picker(tv);
    const result = await tv.page.evaluate(async () => {
        const harness = window.harness;
        const server = harness.server;
        const root = document.getElementById("root");
        if (server === undefined || root === null) { throw new Error("profile flow required"); }
        harness.profileController?.destroy();
        let controller: ReturnType<typeof harness.mountProfiles> | undefined;
        const stop = server.session.onAuthorityChange((change) => {
            if (change.reason === "signed_out") {
                controller?.destroy();
                harness.mount({ storage: "cleared", server: "not_signed_in" });
            }
        });
        controller = harness.mountProfiles(root, { server, onSelected: () => undefined, onSignedOut: () => undefined, onChangeServer: () => undefined });
        await server.session.logout();
        stop();
        return { screen: document.querySelector("[data-screen]")?.getAttribute("data-screen"), styled: root.classList.contains("signin") };
    });
    assert.deepEqual(result, { screen: "entry", styled: true });
});

tvTest("repeated profile teardown preserves a successor sign-in screen and its styling", async (tv) => {
    await picker(tv);
    await tv.page.evaluate(() => {
        const harness = window.harness;
        const server = harness.server;
        const root = document.getElementById("root");
        if (server === undefined || root === null) { throw new Error("profile flow required"); }
        harness.profileController?.destroy();
        let complete = (): void => undefined;
        const handedBack = new Promise<void>((resolve) => { complete = resolve; });
        const controller = harness.mountProfiles(root, { server, onSelected: () => undefined, onSignedOut: (notice) => { harness.mount(notice); complete(); }, onChangeServer: () => undefined });
        Reflect.set(window, "__teardownTest", { controller, handedBack });
    });
    await screenIs(tv, "profiles");
    const result = await tv.page.evaluate(async () => {
        const root = document.getElementById("root");
        const state = Reflect.get(window, "__teardownTest") as { controller: { destroy(): void }; handedBack: Promise<void> } | undefined;
        if (root === null || state === undefined) { throw new Error("teardown test setup missing"); }
        const signOut = document.querySelector('[data-focus="signout"]');
        if (!(signOut instanceof HTMLElement)) { throw new Error("sign-out control required"); }
        signOut.click();
        const confirm = document.querySelector('[data-focus="confirm-signout"]');
        if (!(confirm instanceof HTMLElement)) { throw new Error("sign-out confirmation required"); }
        confirm.click();
        await state.handedBack;
        state.controller.destroy();
        return { screen: document.querySelector("[data-screen]")?.getAttribute("data-screen"), styled: root.classList.contains("signin") };
    });
    assert.deepEqual(result, { screen: "entry", styled: true });
});

tvTest("a restored sign-in whose password must be reset shows the refusal on the profile picker", async (tv) => {
    await picker(tv);
    tv.fake.passwordChangeRequired = true;
    tv.fake.expireAccessTokens();
    await tv.page.evaluate(() => window.harness.mount());
    await screenIs(tv, "profiles-error");
    await shows(tv, "Not allowed");
    await shows(tv, "Your password needs to be reset. Use the Silo mobile app or website to set a new one, then come back.");
    assert.equal(await tv.page.evaluate(() => window.harness.handoffs[1]?.restore), "signed_in");
    assert.equal(tv.fake.revokedSessions.size, 0, "the session stays until the password is reset elsewhere");
    assert.equal(await tv.page.evaluate(() => window.harness.keyManager?.items.size), 1);
    assert.equal(await tv.focused(), "change-account");
    await tv.page.keyboard.press("ArrowUp");
    assert.equal(await tv.focused(), "retry");
    await tv.page.keyboard.press("ArrowDown");
    assert.equal(await tv.focused(), "change-account");
    await tv.page.keyboard.press("ArrowRight");
    assert.equal(await tv.focused(), "signout");
    await tv.page.keyboard.press("ArrowLeft");
    const loads = tv.fake.paths().filter((path) => path === "GET /profiles").length;
    await tv.page.keyboard.press("ArrowUp");
    await tv.page.keyboard.press("Enter");
    await screenIs(tv, "profiles-error");
    assert.equal(await tv.focused(), "change-account", "a retry that is still refused focuses Change account");
    assert.ok(tv.fake.paths().filter((path) => path === "GET /profiles").length > loads);
    assert.equal((await handed(tv)).length, 0, "no profile is chosen");
    await tv.page.keyboard.press("ArrowRight");
    assert.equal(await tv.focused(), "signout");
    await tv.page.keyboard.press("Enter");
    await screenIs(tv, "profiles:signout");
    await tv.page.keyboard.press("Enter");
    await screenIs(tv, "profiles-error");
    await shows(tv, "Not allowed");
    assert.equal(await tv.focused(), "signout", "Cancel returns to Sign out on the refusal");
    assert.equal(tv.fake.revokedSessions.size, 0);
    await tv.page.getByRole("button", { name: "Change account", exact: true }).click();
    assert.equal(await tv.page.locator('[data-screen="server-selection"]').count(), 1);
    assert.equal(tv.fake.revokedSessions.size, 0, "changing account does not sign this one out");
});

for (const count of [0, 4, 5, 6, 7]) {
    tvTest(`${count + 1} picker tiles keep every column reachable from the footer`, async tv => {
        await tv.page.emulateMedia({ reducedMotion: "reduce" });
        tv.fake.profiles = { ...tv.fake.profiles, items: Array.from({ length: count }, (_, index) => profile(`p-${index}`, `Profile ${index}`)) };
        await picker(tv);
        const keys = [...Array.from({ length: count }, (_, index) => `profile:p-${index}`), "add-profile"];
        for (let index = 0; index < keys.length; index++) {
            const key = keys[index];
            assert.ok(key !== undefined);
            await tv.page.locator(`[data-focus="${key}"]`).focus();
            for (let row = Math.floor(index / 6); row < Math.ceil(keys.length / 6); row++) await tv.page.keyboard.press("ArrowDown");
            assert.ok(["change-server", "signout"].includes(await tv.focused() ?? ""));
            const origin = index >= 6 ? key : keys.length > 6 ? keys[Math.min(index % 6 + 6, keys.length - 1)] : key;
            await tv.page.keyboard.press("ArrowUp");
            assert.equal(await tv.focused(), origin);
            const visible = await tv.page.evaluate(() => {
                const avatar = document.activeElement?.querySelector('.profile-face,.profile-add-circle');
                const grid = document.querySelector('.profile-grid');
                if (avatar === null || avatar === undefined || grid === null) return false;
                const a = avatar.getBoundingClientRect(), g = grid.getBoundingClientRect();
                return a.top - 12 >= g.top && a.bottom + 12 <= g.bottom && a.left - 12 >= g.left && a.right + 12 <= g.right;
            });
            assert.equal(visible, true, "the restored avatar and focus ring remain inside the grid viewport");
        }
    });
}

tvTest("Add uses the avatar focus footprint and respects reduced motion", async tv => {
    await picker(tv);
    await tv.page.locator('[data-focus="add-profile"]').focus();
    const diameter = () => tv.page.locator('.profile-add-circle').evaluate(node => node.getBoundingClientRect().width);
    await tv.eventually(async () => Math.abs(await diameter() - 246.4) < .02, "the Add focus animation finishes at the source-sized diameter");
    await tv.page.emulateMedia({ reducedMotion: "reduce" });
    await tv.eventually(async () => await diameter() === 220, "reduced motion retains the base diameter");
    assert.equal(await tv.focused(), "add-profile");
});

tvTest("an SVG avatar URL gives way to the preset's flat PNG, as Apple's resolver does", async tv => {
    const seen: string[] = [];
    await tv.page.route("https://api.dicebear.com/**", route => { seen.push(route.request().url()); return route.fulfill({ contentType: "image/png", body: Buffer.alloc(0) }); });
    tv.fake.profiles = { ...tv.fake.profiles, items: [
        { ...profile("preset", "Preset"), avatar_url: "https://api.dicebear.com/9.x/bottts-neutral/svg?backgroundType=gradientLinear&seed=robot&size=256", avatar: "preset:dicebear:bottts-neutral:robot" },
    ] };
    await picker(tv);
    assert.equal(new URL(await tv.page.locator('[data-focus="profile:preset"] img').getAttribute("src") ?? "").pathname, "/9.x/bottts-neutral/png");
    assert.equal(new URL(await tv.page.locator('[data-focus="profile:preset"] img').getAttribute("src") ?? "").searchParams.get("backgroundType"), null);
    assert.equal(seen.some(url => url.includes("/svg")), false);
});

tvTest("picker images retain emoji and initials on error and remove fallback after transparent artwork loads", async tv => {
    await tv.page.route("**/art/transparent-profile.png", route => route.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="220" height="220"/>' }));
    await tv.page.route("**/art/broken-profile.png", route => route.abort());
    tv.fake.profiles = { ...tv.fake.profiles, items: [
        { ...profile("resolved", "Resolved"), avatar_url: "/art/transparent-profile.png", avatar: "Fox" },
        { ...profile("broken", "Broken"), avatar_url: "/art/broken-profile.png", avatar: "Fox" },
        { ...profile("upload", "Upload"), avatar: "upload:opaque" },
        { ...profile("blank", "   "), avatar: "" },
    ] };
    await picker(tv);
    await tv.eventually(async () => tv.page.locator('[data-focus="profile:resolved"] .navigation-avatar-fallback').isHidden(), "the transparent avatar loaded");
    assert.equal(await tv.page.locator('[data-focus="profile:resolved"] img').isVisible(), true);
    assert.equal(await tv.page.locator('[data-focus="profile:broken"] .navigation-avatar-fallback').textContent(), "Fox");
    assert.equal(await tv.page.locator('[data-focus="profile:broken"] .navigation-avatar-fallback').isVisible(), true);
    assert.equal(await tv.page.locator('[data-focus="profile:upload"] .navigation-avatar-fallback').textContent(), "U");
    assert.equal(await tv.page.locator('[data-focus="profile:blank"] .navigation-avatar-fallback').textContent(), "?");
});

tvTest("late library choices preserve the form inputs and selected child restrictions reach creation", async tv => {
    const libraries = tv.fake.hold("/user/libraries");
    let submitted: Record<string, unknown> | undefined;
    tv.fake.catalog = { route: (method, path, _profile, body) => {
        if (method === "GET" && path === "/user/libraries") return { status: 200, body: { items: [{ id: "movies", name: "Movies", type: "movies", sort_order: 0 }] } };
        if (method === "POST" && path === "/profiles") { submitted = body; return { status: 409 }; }
        return undefined;
    } };
    await picker(tv);
    await tv.page.getByRole("button", { name: "Add", exact: true }).click();
    await screenIs(tv, "profile-create");
    assert.equal(await tv.page.locator('.profile-preset').first().evaluate(node => node.getBoundingClientRect().height), 96);
    await tv.page.getByRole("button", { name: "Initials", exact: true }).click();
    await tv.page.locator("#create-profile-name").fill("Kid");
    await tv.page.locator("#create-profile-pin").fill("2468");
    await tv.page.getByRole("button", { name: "Child Profile: Off", exact: true }).click();
    await tv.page.getByRole("button", { name: "Restrict libraries: Off", exact: true }).click();
    const name = await tv.page.locator("#create-profile-name").elementHandle();
    assert.ok(name !== null);
    await tv.page.locator("#create-profile-name").focus();
    libraries.release();
    await tv.page.getByRole("button", { name: "Movies: Blocked", exact: true }).waitFor();
    assert.equal(await name.evaluate(element => element.isConnected), true);
    assert.equal(await tv.focused(), "create-name");
    assert.equal(await tv.page.locator("#create-profile-pin").inputValue(), "2468");
    await tv.page.getByRole("button", { name: "Movies: Blocked", exact: true }).click();
    await tv.page.getByRole("button", { name: "Create Profile", exact: true }).click();
    await screenIs(tv, "profile-create:alert");
    await tv.page.getByRole("alertdialog").waitFor();
    await shows(tv, "Can't Create Profile");
    await tv.page.locator('[data-focus="refusal-ok"]').click();
    await screenIs(tv, "profile-create");
    assert.deepEqual(submitted, { name: "Kid", pin: "2468", is_child: true, max_content_rating: "PG", library_restrictions_enabled: true, allowed_library_ids: ["movies"] });
    assert.equal(await tv.focused(), "create-name");
    assert.equal(await tv.page.locator("#create-profile-pin").inputValue(), "");
});

tvTest("a delayed creation reply cannot replace cancellation or issue a second write", async tv => {
    tv.fake.catalog = { route: (method, path) => method === "POST" && path === "/profiles" ? { status: 201, body: profile("late", "Late") } : undefined };
    await picker(tv);
    await tv.page.getByRole("button", { name: "Add", exact: true }).click();
    await screenIs(tv, "profile-create");
    await tv.page.locator("#create-profile-name").fill("Late");
    const held = tv.fake.hold("/profiles", true);
    await tv.page.getByRole("button", { name: "Create Profile", exact: true }).click();
    await tv.eventually(async () => tv.fake.paths().includes("POST /profiles"), "the held creation");
    await tv.remote(BACK);
    await screenIs(tv, "profile-create-uncertain");
    held.release();
    await tv.jump(0);
    assert.equal(await tv.screen(), "profile-create-uncertain");
    assert.equal((await handed(tv)).length, 0);
    assert.equal(tv.fake.paths().filter(path => path === "POST /profiles").length, 1);
});

tvTest("creation borrows the primary, sends one explicit request and returns to the created tile", async tv => {
    const created = { ...profile("new-profile", "Guest"), is_primary: false };
    let body: Record<string, unknown> | undefined;
    let acting: string | undefined;
    tv.fake.catalog = { route: (method, path, profileId, payload) => {
        if (method !== "POST" || path !== "/profiles") return undefined;
        body = payload; acting = profileId;
        const items = tv.fake.profiles.items;
        assert.ok(Array.isArray(items));
        tv.fake.profiles = { ...tv.fake.profiles, items: [...items, created] };
        return { status: 201, body: created };
    } };
    await picker(tv);
    await tv.page.getByRole("button", { name: "Add", exact: true }).click();
    await screenIs(tv, "profile-create");
    await tv.page.getByRole("button", { name: "Initials", exact: true }).click();
    await tv.page.getByRole("textbox", { name: "Profile name", exact: true }).fill("  Guest  ");
    await tv.page.locator("#create-profile-pin").fill("1234");
    assert.equal(await tv.page.locator(".profile-create-preview .profile-name").textContent(), "  Guest  ");
    const held = tv.fake.hold("/profiles");
    await tv.page.getByRole("button", { name: "Create Profile", exact: true }).click();
    await tv.eventually(async () => tv.fake.paths().includes("POST /profiles"), "the creation request");
    await tv.page.getByRole("button", { name: "Creating profile", exact: true }).click();
    assert.equal(tv.fake.paths().filter(path => path === "POST /profiles").length, 1);
    assert.equal((await handed(tv)).length, 0);
    held.release();
    await screenIs(tv, "profiles");
    assert.equal(await tv.focused(), "profile:new-profile");
    assert.equal(acting, "p-owner");
    assert.deepEqual(body, { name: "Guest", pin: "1234", is_child: false });
    assert.equal((await handed(tv)).length, 0, "management does not launch Home");
});

tvTest("creation validates locally and cancellation restores Add without launching a profile", async tv => {
    await picker(tv);
    await tv.page.getByRole("button", { name: "Add", exact: true }).click();
    await screenIs(tv, "profile-create");
    await shows(tv, "Pick a look and give it a name.");
    assert.equal(await tv.page.locator('[data-focus="create-cancel"]').count(), 0);
    assert.equal(await tv.page.locator('[data-focus="create-header-cancel"]').count(), 1);
    assert.equal(await tv.page.locator(".profile-create-preview .profile-name").textContent(), "Your Name");
    assert.equal(await tv.page.locator(".profile-create-preview-hint").isVisible(), true);
    assert.equal(await tv.page.locator(".profile-create-pin-hint").isHidden(), true);
    const submit = tv.page.locator('[data-focus="create-submit"]');
    assert.equal(await submit.getAttribute("aria-disabled"), "true");
    assert.equal(await submit.isDisabled(), true);
    await submit.click({ force: true });
    assert.equal(tv.fake.paths().filter(path => path === "POST /profiles").length, 0);

    await tv.page.getByRole("button", { name: "Child Profile: Off", exact: true }).click();
    await shows(tv, "Restricts content to kid-friendly ratings");
    const ratingButton = tv.page.locator('[data-focus="create-rating"]');
    const seenRatings: string[] = [];
    for (let step = 0; step < 5; step++) {
        seenRatings.push((await ratingButton.innerText()).trim());
        await ratingButton.click();
    }
    assert.deepEqual(seenRatings.slice(0, 4), [
        "Maximum content rating: PG / TV-PG / TV-Y7",
        "Maximum content rating: PG-13 / TV-14",
        "Maximum content rating: R / TV-MA / NC-17",
        "Maximum content rating: G / TV-G",
    ]);
    assert.equal(seenRatings[4], seenRatings[0], "ratings cycle across G, PG, PG-13, R with no standalone NC-17 option");
    assert.equal(seenRatings.some(text => text.endsWith(": NC-17")), false);
    await tv.page.getByRole("button", { name: "Child Profile: On", exact: true }).click();

    await tv.page.locator("#create-profile-name").fill("Guest");
    assert.equal(await tv.page.locator(".profile-create-preview-hint").isHidden(), true);
    assert.equal(await submit.getAttribute("aria-disabled"), "false");
    assert.equal(await submit.isDisabled(), false);
    await tv.page.locator("#create-profile-pin").fill("123");
    assert.equal(await tv.page.locator(".profile-create-pin-hint").isVisible(), true);
    assert.equal(await submit.getAttribute("aria-disabled"), "true");
    assert.equal(await submit.isDisabled(), true);
    await submit.click({ force: true });
    assert.equal(tv.fake.paths().filter(path => path === "POST /profiles").length, 0);

    await tv.remote(BACK);
    await screenIs(tv, "profiles");
    assert.equal(await tv.focused(), "add-profile");
    assert.equal((await handed(tv)).length, 0);
    await tv.page.getByRole("button", { name: "Change account", exact: true }).click();
    assert.equal(await tv.page.locator('[data-screen="server-selection"]').count(), 1);
    assert.equal(tv.fake.revokedSessions.size, 0);
});

tvTest("bootstrap creation omits primary and restricted access context", async tv => {
    tv.fake.profiles = { ...tv.fake.profiles, items: [] };
    let body: Record<string, unknown> | undefined;
    let acting: string | undefined;
    const created = { ...profile("first", "First"), is_primary: true };
    tv.fake.catalog = { route: (method, path, profileId, payload) => {
        if (method !== "POST" || path !== "/profiles") return undefined;
        body = payload; acting = profileId;
        tv.fake.profiles = { ...tv.fake.profiles, items: [created] };
        return { status: 201, body: created };
    } };
    await picker(tv);
    await tv.page.keyboard.press("Enter");
    await screenIs(tv, "profile-create");
    assert.equal(await tv.page.locator('[data-focus="create-child"]').count(), 0);
    await tv.page.getByRole("button", { name: "Initials", exact: true }).click();
    await tv.page.locator("#create-profile-name").fill("First");
    await tv.page.getByRole("button", { name: "Create Profile", exact: true }).click();
    await screenIs(tv, "profiles");
    assert.equal(await tv.focused(), "profile:first");
    assert.equal(acting, undefined);
    assert.deepEqual(body, { name: "First" });
});

tvTest("creation cannot repaint or retain borrowed authority when selection synchronously destroys the picker", async tv => {
    await picker(tv);
    await tv.page.evaluate(() => {
        const harness = window.harness;
        const server = harness.server;
        const root = document.getElementById("root");
        if (server === undefined || root === null) throw new Error("profile flow required");
        const stop = server.session.onAuthorityChange(change => {
            if (change.reason !== "profile_selected") return;
            stop();
            harness.profileController?.destroy();
            const successor = document.createElement("section"); successor.dataset.screen = "successor";
            const control = document.createElement("button"); control.textContent = "Successor"; control.dataset.focus = "successor";
            successor.appendChild(control); root.replaceChildren(successor); control.focus();
        });
    });
    await tv.page.getByRole("button", { name: "Add", exact: true }).click();
    const result = await tv.page.evaluate(() => ({ screen: document.querySelector('[data-screen]')?.getAttribute('data-screen'),
        focus: document.activeElement?.getAttribute('data-focus'), acting: window.harness.server?.session.activeProfile?.id }));
    assert.deepEqual(result, { screen: "successor", focus: "successor", acting: undefined });
    assert.equal((await handed(tv)).length, 0);
});

tvTest("a structured creation rejection keeps the editable draft instead of treating the write as uncertain", async tv => {
    await picker(tv);
    await tv.page.getByRole("button", { name: "Add", exact: true }).click();
    await screenIs(tv, "profile-create");
    await tv.page.locator("#create-profile-name").fill("Guest");
    await tv.page.locator("#create-profile-pin").fill("1234");
    tv.fake.script("/profiles", { status: 409, headers: { "Content-Type": "application/problem+json" }, body: {
        ...fixture("rate_limited"), status: 409, type: "https://silo.example.test/problems/profile_name_conflict",
    } });
    await tv.page.getByRole("button", { name: "Create Profile", exact: true }).click();
    await screenIs(tv, "profile-create:alert");
    await tv.page.getByRole("alertdialog").waitFor();
    await shows(tv, "Can't Create Profile");
    assert.equal(await tv.focused(), "refusal-ok");
    await tv.page.keyboard.press("Enter");
    await screenIs(tv, "profile-create");
    assert.equal(await tv.focused(), "create-name");
    assert.equal(await tv.page.locator("#create-profile-name").inputValue(), "Guest");
    assert.equal(await tv.page.locator("#create-profile-pin").inputValue(), "");
    assert.equal(await tv.page.getByRole("button", { name: "Create Profile", exact: true }).isVisible(), true);
    assert.equal(tv.fake.paths().filter(path => path === "POST /profiles").length, 1);
});

tvTest("an uncertain creation requires list reconciliation instead of replaying the write", async tv => {
    await picker(tv);
    await tv.page.getByRole("button", { name: "Add", exact: true }).click();
    await screenIs(tv, "profile-create");
    await tv.page.locator("#create-profile-name").fill("Guest");
    tv.fake.script("/profiles", { status: 503 });
    await tv.page.getByRole("button", { name: "Create Profile", exact: true }).click();
    await screenIs(tv, "profile-create-error");
    assert.equal(await tv.page.getByRole("button", { name: "Create Profile", exact: true }).count(), 0);
    await tv.page.keyboard.press("Enter");
    await screenIs(tv, "profile-create-uncertain");
    await tv.page.keyboard.press("Enter");
    await screenIs(tv, "profiles");
    assert.equal(tv.fake.paths().filter(path => path === "POST /profiles").length, 1);
    assert.equal((await handed(tv)).length, 0);
});

tvTest("a PIN-protected primary verifies for creation and cancellation never launches Home", async tv => {
    const items = tv.fake.profiles.items;
    assert.ok(Array.isArray(items));
    const child = items.find((item: Record<string, unknown>) => item.id === "p-kid") as Record<string, unknown>;
    tv.fake.profiles = { ...tv.fake.profiles, items: [{ ...child, is_primary: true }] };
    await picker(tv);
    await tv.page.getByRole("button", { name: "Add", exact: true }).click();
    await screenIs(tv, "pin");
    await enterPin(tv, "1111");
    await shows(tv, "Wrong PIN. Try again.");
    await enterPin(tv, KID_PIN);
    await screenIs(tv, "profile-create");
    await tv.remote(BACK);
    await screenIs(tv, "profiles");
    assert.equal(await tv.focused(), "add-profile");
    assert.equal((await handed(tv)).length, 0);
    assert.equal(tv.fake.paths().filter(path => path === "POST /profiles").length, 0);
});

tvTest("an empty household offers creation and a failed list offers Try again", async (tv) => {
    tv.fake.script("/profiles", { status: 200, body: { ...tv.fake.profiles, items: [] } });
    await signIn(tv);
    await screenIs(tv, "profiles");
    assert.equal(await tv.focused(), "add-profile");
    await tv.page.keyboard.press("Enter");
    await screenIs(tv, "profile-create");
    tv.fake.script("/profiles", { status: 500 });
    await tv.remote(BACK);
    await screenIs(tv, "profiles-error");
    await shows(tv, "Something went wrong");
    await shows(tv, "The server ran into a problem. Try again in a moment.");
    assert.equal(await tv.focused(), "retry");
    await tv.page.keyboard.press("Enter");
    await screenIs(tv, "profiles");
});

tvTest("submitting a restricted child profile without selected libraries shows a refusal dialog without POST and returns focus to Restrict libraries", async tv => {
    tv.fake.catalog = { route: (method, path) => method === "GET" && path === "/user/libraries" ? { status: 200, body: { items: [{ id: "movies", name: "Movies", type: "movies", sort_order: 0 }] } } : undefined };
    await picker(tv);
    await tv.page.getByRole("button", { name: "Add", exact: true }).click();
    await screenIs(tv, "profile-create");
    await tv.page.locator("#create-profile-name").fill("Kid");
    await tv.page.locator('[data-focus="create-child"]').click();
    await tv.page.locator('[data-focus="create-libraries"]').click();
    await tv.page.locator('[data-focus="library:movies"]').waitFor();
    await tv.page.getByRole("button", { name: "Create Profile", exact: true }).click();
    await screenIs(tv, "profile-create:alert");
    await tv.page.getByRole("alertdialog").waitFor();
    await shows(tv, "Choose a Library");
    await shows(tv, "Select at least one library for this child profile.");
    assert.equal(tv.fake.paths().filter(path => path === "POST /profiles").length, 0);
    await tv.page.keyboard.press("Enter");
    await screenIs(tv, "profile-create");
    assert.equal(await tv.focused(), "create-libraries");
    assert.equal(tv.fake.paths().filter(path => path === "POST /profiles").length, 0);
});

tvTest("remembered-profile offline restore keeps the Auger startup splash mounted until restoreOffline resolves (#992)", async tv => {
    await picker(tv);
    const owner: ProfileSummary = { id: "p-owner", name: "Owner", hasPin: false, isPrimary: true, isChild: false, avatarUrl: undefined };
    const mountHeldOfflineLaunch = async (): Promise<number> => {
        return await tv.page.evaluate(() => {
            const harness = window.harness;
            const server = harness.server;
            const root = document.getElementById("root");
            if (server === undefined || root === null) throw new Error("profile flow required");
            harness.profileController?.destroy();
            const baseline = harness.catalogListeners();
            let resolveRestore: ((value: ProfileSummary | undefined) => void) | undefined;
            const held = new Promise<ProfileSummary | undefined>(resolve => { resolveRestore = resolve; });
            const launch = Object.create(server.profileLaunch) as typeof server.profileLaunch;
            Object.defineProperty(launch, "remembered", { get: () => true });
            launch.requiresSelection = () => false;
            launch.restoreOffline = () => held;
            const selected: string[] = [];
            const controller = harness.mountProfiles(root, {
                server: { ...server, localRestore: true },
                launch,
                onSelected: active => { selected.push(active.profile.id); },
                onSignedOut: () => undefined,
                onChangeServer: () => undefined,
            });
            Reflect.set(globalThis, "__heldLaunch", { controller, selected, resolve: resolveRestore });
            return baseline;
        });
    };

    const baselineListeners = await mountHeldOfflineLaunch();
    const splash = tv.page.locator(".auger-startup-splash");
    await splash.waitFor({ state: "visible" });
    await tv.jump(500);
    assert.equal(await splash.count(), 1, "splash stays mounted while restoreOffline is pending");
    const state = await splash.evaluate(node => {
        const img = node.querySelector("img.auger-loading-wordmark");
        return {
            color: getComputedStyle(node).color,
            focused: document.activeElement === node,
            src: img?.getAttribute("src") ?? null,
            loaded: img instanceof HTMLImageElement && img.complete && img.naturalWidth > 0,
            hasSpinner: node.querySelector(".marquee-spinner") !== null,
            lang: node.getAttribute("lang"),
            dir: node.getAttribute("dir"),
            listeners: window.harness.catalogListeners(),
        };
    });
    assert.equal(state.color, "rgb(237, 237, 237)");
    assert.equal(state.focused, true);
    assert.equal(state.src, "img/auger-wordmark.png");
    assert.equal(state.loaded, true);
    assert.equal(state.hasSpinner, true);
    assert.equal(state.lang, "en");
    assert.equal(state.dir, "ltr");
    assert.equal(state.listeners, baselineListeners + 2);

    await tv.page.evaluate(() => {
        window.harness.showLanguage("de");
        window.harness.landLanguage("de", { "common.loading": "Wird geladen" });
    });
    assert.equal(await splash.getAttribute("aria-label"), "Wird geladen");
    assert.equal(await splash.getAttribute("lang"), "de");
    assert.equal(await splash.getAttribute("dir"), "ltr");
    await tv.page.evaluate(() => { window.harness.showLanguage(null); });

    await tv.page.evaluate(profile => {
        const held = Reflect.get(globalThis, "__heldLaunch") as {
            controller: { destroy(): void };
            selected: string[];
            resolve?: (value: ProfileSummary | undefined) => void;
        };
        held.resolve?.(profile);
    }, owner);

    await tv.eventually(async () => await splash.count() === 0, "splash removed once restoreOffline resolves");
    const afterResolve = await tv.page.evaluate(() => ({
        listeners: window.harness.catalogListeners(),
        selected: (Reflect.get(globalThis, "__heldLaunch") as { selected: string[] }).selected,
    }));
    assert.deepEqual(afterResolve.selected, [owner.id]);
    assert.equal(afterResolve.listeners, baselineListeners + 1, "clearLaunchSplash releases the launch splash catalog listener on resolve");

    const afterDestroy = await tv.page.evaluate(() => {
        const held = Reflect.get(globalThis, "__heldLaunch") as { controller: { destroy(): void } };
        held.controller.destroy();
        Reflect.deleteProperty(globalThis, "__heldLaunch");
        return window.harness.catalogListeners();
    });
    assert.equal(afterDestroy, baselineListeners);

    const secondBaseline = await mountHeldOfflineLaunch();
    await splash.waitFor({ state: "visible" });
    assert.equal(await tv.page.evaluate(() => window.harness.catalogListeners()), secondBaseline + 2);
    const destroyedWhilePending = await tv.page.evaluate(() => {
        const held = Reflect.get(globalThis, "__heldLaunch") as { controller: { destroy(): void } };
        held.controller.destroy();
        Reflect.deleteProperty(globalThis, "__heldLaunch");
        return window.harness.catalogListeners();
    });
    assert.equal(await splash.count(), 0);
    assert.equal(destroyedWhilePending, secondBaseline, "controller.destroy releases the launch splash catalog listener while restoreOffline is pending");
});
