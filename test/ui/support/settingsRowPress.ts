import assert from "node:assert/strict";
import type { Locator } from "playwright";
import type { Tv } from "./tv.ts";

/** TVSettingsComponents.swift:208,214,272,279 and SiloTheme.swift:164 at silo-apple 08ff656f. */
export async function focusSettingsRow(row: Locator): Promise<void> {
    await row.focus();
    // Tizen draws no motion outside the player: the focus scale holds at once with no transition.
    const style = await row.evaluate(node => {
        const css = getComputedStyle(node);
        return { transform: css.transform, duration: css.transitionDuration, animations: node.getAnimations().length };
    });
    assert.deepEqual(style, { transform: "matrix(1.012, 0, 0, 1.012, 0, 0)", duration: "0s", animations: 0 });
}

export async function holdSettingsRow(tv: Tv, row: Locator): Promise<void> {
    await tv.page.keyboard.down("Enter");
    assert.equal(await row.getAttribute("data-pressed"), "");
    const style = await row.evaluate(node => {
        const css = getComputedStyle(node);
        return { transform: css.transform, duration: css.transitionDuration, animations: node.getAnimations().length };
    });
    assert.deepEqual(style, { transform: "matrix(0.98, 0, 0, 0.98, 0, 0)", duration: "0s", animations: 0 });
}
