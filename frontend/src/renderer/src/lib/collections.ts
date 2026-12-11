type Row = {
    id: string;
    updated_at: Date;
};

// Same rows at the same versions, in any order.
export function sameSet(a: Row[], b: Row[]): boolean {
    if (a.length !== b.length) return false;
    const keyify = (item: Row) => `${item.id}:${item.updated_at.getTime()}`;
    const sa = a.map(keyify).toSorted();
    const sb = b.map(keyify).toSorted();
    return sa.every((v, i) => v === sb[i]);
}

export const replaceById = <T extends { id: string }>(list: T[], row: T): T[] =>
    list.map((x) => (x.id === row.id ? row : x));

// Replaces the row with the same id, or appends it.
export const upsertById = <T extends { id: string }>(list: T[], row: T): T[] =>
    list.some((x) => x.id === row.id) ? replaceById(list, row) : [...list, row];

// Swaps in a saved row unless the list already holds a newer version of it (the
// response to a later save that arrived first).
export const replaceIfNewer = <T extends Row>(list: T[], row: T): T[] =>
    list.map((x) => (x.id === row.id && x.updated_at <= row.updated_at ? row : x));
