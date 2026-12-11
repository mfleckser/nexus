import { describe, expect, it } from "vitest";
import { replaceById, replaceIfNewer, sameSet, upsertById } from "./collections";

const row = (id: string, updated: number, title = id) => ({ id, updated_at: new Date(updated), title });

describe("sameSet", () => {
    it("ignores order but not versions", () => {
        expect(sameSet([row("a", 1), row("b", 2)], [row("b", 2), row("a", 1)])).toBe(true);
        expect(sameSet([row("a", 1)], [row("a", 2)])).toBe(false);
        expect(sameSet([row("a", 1)], [row("a", 1), row("b", 1)])).toBe(false);
    });
});

describe("replaceById / upsertById", () => {
    it("replaces in place", () => {
        const list = [row("a", 1), row("b", 1)];
        expect(replaceById(list, row("a", 2, "new"))).toEqual([row("a", 2, "new"), row("b", 1)]);
        expect(upsertById(list, row("b", 2, "new"))).toEqual([row("a", 1), row("b", 2, "new")]);
    });

    it("upsert appends a missing row; replace leaves the list alone", () => {
        const list = [row("a", 1)];
        expect(upsertById(list, row("c", 1))).toEqual([row("a", 1), row("c", 1)]);
        expect(replaceById(list, row("c", 1))).toEqual(list);
    });
});

describe("replaceIfNewer", () => {
    it("replaces an optimistic row, which keeps the old updated_at", () => {
        expect(replaceIfNewer([row("a", 1, "optimistic")], row("a", 5, "saved"))).toEqual([row("a", 5, "saved")]);
    });

    it("keeps a newer saved row when an older save's response lands after it", () => {
        const list = [row("a", 9, "second save")];
        expect(replaceIfNewer(list, row("a", 5, "first save"))).toEqual(list);
    });
});
