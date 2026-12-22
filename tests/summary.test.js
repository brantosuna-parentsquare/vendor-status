import { test } from "node:test";
import assert from "node:assert/strict";
import { summarize } from "../js/summary.js";

const r = (name, rank) => ({ name, rank });

test("all clear only when every vendor was checked", () => {
    assert.equal(summarize([r("A", 0), r("B", 0)]).color, "emerald");
    const s = summarize([r("A", 0), r("B", 0), r("C", -1)]);
    assert.equal(s.color, "slate");
    assert.equal(s.text, "2 operational, 1 couldn't be checked: C");
    assert.equal(summarize([r("A", -1), r("B", -1)]).text, "Vendor status couldn't be checked");
});

test("issues come first, worst first, and unchecked vendors are noted", () => {
    const s = summarize([r("A", 2), r("B", 4), r("C", -1), r("D", 1)]);
    assert.equal(s.color, "rose");
    assert.equal(s.text, "2 vendors reporting issues: B, A");
    assert.deepEqual(s.notes, ["couldn't check C"]);
});

test("maintenance is kept when some vendors couldn't be checked", () => {
    const s = summarize([r("A", 0), r("B", 1), r("C", -1)]);
    assert.equal(s.color, "slate");
    assert.deepEqual(s.notes, ["maintenance or notices at B"]);
    assert.equal(summarize([r("A", 0), r("B", 1)]).color, "blue");
});

test("old data is noted, without listing every vendor", () => {
    const old = () => true;
    assert.deepEqual(summarize([r("A", 0), r("B", 0)], old).notes, ["showing old data for all vendors"]);
    assert.deepEqual(summarize([r("A", 0), r("B", 0)], x => x.name === "B").notes, ["showing old data for B"]);
});
