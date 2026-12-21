import { test } from "node:test";
import assert from "node:assert/strict";
import { shouldShow, SHOW_AFTER_PX } from "../js/back-to-top.js";

test("back to top shows only after scrolling past the threshold", () => {
    assert.equal(shouldShow(0), false);
    assert.equal(shouldShow(SHOW_AFTER_PX), false);
    assert.equal(shouldShow(SHOW_AFTER_PX + 1), true);
    assert.equal(shouldShow(50, 10), true);
});
