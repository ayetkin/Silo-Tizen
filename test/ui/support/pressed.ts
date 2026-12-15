import assert from "node:assert/strict";
import type { Locator } from "playwright";
import { afterPaint, type Tv } from "./tv.ts";

/** Drains in-flight replies and repaints until no follow-up read started during paint. */
async function settleBeforePress(tv: Tv): Promise<void> {
    await tv.eventually(async () => {
        if (tv.pendingReplies > tv.fake.heldReplies) return false;
        await afterPaint(tv);
        return tv.pendingReplies <= tv.fake.heldReplies;
    }, "pending replies settled before press check");
}

/** Reads the rendered look and checks that focus and press snap with no CSS transition (Tizen draws no motion outside the player). */
export async function assertSelectLook(tv: Tv, key: string, expected: {
    focusScale: number; heldScale: number; opacity: number; face?: string;
}): Promise<void> {
    await settleBeforePress(tv);
    const control = tv.page.locator(`[data-focus="${key}"]`);
    const handle = await control.elementHandle();
    assert.ok(handle !== null);
    await control.evaluate(node => {
        if (!(node instanceof HTMLElement)) throw new Error("control missing");
        node.blur();
        for (const animation of document.getAnimations()) animation.finish();
        node.getBoundingClientRect();
        node.dataset.testActivations = "0";
        node.addEventListener("click", () => { node.dataset.testActivations = String(Number(node.dataset.testActivations) + 1); });
        // Freeze each transition in the event's task, before a slow protocol round trip can finish it.
        node.addEventListener("keydown", () => {
            for (const animation of node.getAnimations()) animation.pause();
        }, { once: true });
        node.focus();
        for (const animation of node.getAnimations({ subtree: true })) animation.pause();
    });
    const focus = await control.evaluate((node, face) => {
        const target = face === undefined ? node : node.querySelector(face);
        if (target === null) throw new Error("focus face missing");
        const animations = target.getAnimations();
        const durations = animations.map(animation => Number(animation.effect?.getTiming().duration));
        for (const animation of document.getAnimations()) animation.finish();
        return { scale: new DOMMatrix(getComputedStyle(target).transform).a, opacity: getComputedStyle(node).opacity, durations };
    }, expected.face);
    assert.equal(focus.scale, expected.focusScale, "focused scale matches Apple");
    assert.equal(focus.opacity, "1");
    assert.deepEqual(focus.durations, [], "focus snaps with no animation");

    await tv.page.keyboard.down("Enter");
    assert.equal(await control.getAttribute("data-pressed"), "");
    assert.equal(await handle.getAttribute("data-test-activations"), "0", "keydown waits for release");
    const held = await control.evaluate((node, face) => {
        const target = face === undefined ? node : node.querySelector(face);
        if (target === null) throw new Error("focus face missing");
        const style = getComputedStyle(node);
        return { scale: new DOMMatrix(getComputedStyle(target).transform).a, opacity: Number(style.opacity),
            animations: [...node.getAnimations(), ...target.getAnimations()].length };
    }, expected.face);
    assert.equal(held.scale, expected.heldScale, "held scale matches Apple immediately");
    assert.equal(held.opacity, expected.opacity, "held opacity holds at once");
    assert.equal(held.animations, 0, "the press snaps with no animation");
    await tv.page.keyboard.up("Enter");
    assert.equal(await handle.getAttribute("data-test-activations"), "1", "release activates once");
    assert.equal(await handle.getAttribute("data-pressed"), null);
}

export interface PressedExpectation {
    /** Layout scale of the control (or its `face`) when focused and at rest. */
    focusScale: number;
    heldScale: number;
    heldOpacity: number;
    /** A descendant that carries the scale, such as a card's artwork. */
    face?: string;
    /** The property Apple animates as Select goes down and comes up (0.12 s ease-out); absent where Apple snaps. */
    animates?: "scale" | "opacity";
}

/**
 * Holds Select on a focused control without releasing it, then ends the press with another key (as tvOS does when focus moves).
 * Layout scale is the transform times the individual `scale` property.
 */
export async function assertPressedLook(tv: Tv, control: Locator, expected: PressedExpectation, reduced: boolean): Promise<void> {
    await settleBeforePress(tv);
    const handle = await control.elementHandle();
    assert.ok(handle !== null);
    const read = (): Promise<{ scale: number; opacity: number; transitions: { property: string; duration: number; easing: string }[] }> =>
        control.evaluate((node, face) => {
            const target = face === undefined ? node : node.querySelector(face);
            if (target === null) throw new Error("scale face missing");
            const css = getComputedStyle(target);
            const individual = css.scale === "none" ? 1 : Number.parseFloat(css.scale);
            const transitions = [...node.getAnimations({ subtree: true })]
                .filter((animation): animation is CSSTransition => animation instanceof CSSTransition && ["scale", "transform", "opacity"].includes(animation.transitionProperty))
                .map(animation => ({ property: animation.transitionProperty, duration: Number(animation.effect?.getTiming().duration), easing: String(animation.effect?.getTiming().easing) }));
            return { scale: new DOMMatrix(css.transform).a * individual, opacity: Number(getComputedStyle(node).opacity), transitions };
        }, expected.face);
    const settle = (): Promise<void> => control.evaluate(node => { for (const animation of node.getAnimations({ subtree: true })) animation.finish(); node.getBoundingClientRect(); });
    const near = (actual: number, wanted: number, what: string): void => assert.ok(Math.abs(actual - wanted) < 1e-6, `${what}: ${actual}, wanted ${wanted}`);

    await control.evaluate(node => {
        node.blur();
        for (const animation of node.getAnimations({ subtree: true })) animation.finish();
        node.getBoundingClientRect();
        node.dataset.testActivations = "0";
        node.addEventListener("click", () => { node.dataset.testActivations = String(Number(node.dataset.testActivations) + 1); });
        // Freeze each transition in the event's own task, before a slow protocol round trip can finish it.
        // On window, so it runs after the app's document handlers have set or cleared `data-pressed`;
        // getAnimations() then flushes style and returns the transition that change started.
        const freeze = (): void => { for (const animation of node.getAnimations({ subtree: true })) animation.pause(); };
        window.addEventListener("keydown", freeze, { once: true });
        // Only this control's focusout counts: focusing it moves focus off another control first, and that event must not use the listener up.
        const freezeOnBlur = (event: FocusEvent): void => {
            if (event.target !== node) return;
            window.removeEventListener("focusout", freezeOnBlur);
            freeze();
        };
        window.addEventListener("focusout", freezeOnBlur);
        node.focus();
    });
    await settle();
    const focused = await read();
    near(focused.scale, expected.focusScale, "focused scale");
    near(focused.opacity, 1, "focused opacity");

    await tv.page.keyboard.down("Enter");
    assert.equal(await control.getAttribute("data-pressed"), "");
    // Reduce Motion keeps the look and drops the animation.
    const press = expected.animates !== undefined && !reduced;
    const names = async (): Promise<string[]> => (await read()).transitions.map(transition => transition.property);
    const starting = await read();
    if (press) {
        assert.deepEqual(starting.transitions.map(transition => transition.property), [expected.animates], "only the press property animates");
        assert.equal(starting.transitions[0]?.duration, 120);
        assert.equal(starting.transitions[0]?.easing, "ease-out");
    } else assert.deepEqual(starting.transitions, [], "the press snaps");
    await settle();
    const held = await read();
    near(held.scale, expected.heldScale, "held scale");
    near(held.opacity, expected.heldOpacity, "held opacity");
    assert.equal(await handle.getAttribute("data-test-activations"), "0", "keydown waits for release");

    // Focus leaving the control ends the press without running it, as on tvOS.
    await control.evaluate(node => { (node as HTMLElement).blur(); });
    assert.equal(await control.getAttribute("data-pressed"), null);
    // Losing focus also ends the focus lift, so other properties may animate alongside.
    if (press) assert.ok((await names()).some(name => name === expected.animates), "the release animates too");
    await settle();
    await control.evaluate(node => { (node as HTMLElement).focus(); });
    await settle();
    const released = await read();
    near(released.scale, expected.focusScale, "released scale");
    near(released.opacity, 1, "released opacity");
    await tv.page.keyboard.up("Enter");
    assert.equal(await handle.getAttribute("data-test-activations"), "0", "a cancelled press runs nothing");
}
