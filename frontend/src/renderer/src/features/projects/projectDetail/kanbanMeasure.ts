import { fitCount } from "@renderer/lib/kanban";

// DOM measurement for the board's collapsed Complete column (KanbanBoard.tsx).

const px = (v: string) => parseFloat(v) || 0;

// Vertical padding + border of an element.
function verticalChrome(cs: CSSStyleDeclaration): number {
    return px(cs.paddingTop) + px(cs.paddingBottom) + px(cs.borderTopWidth) + px(cs.borderBottomWidth);
}

// Height from an element's first in-flow child's top to its last one's bottom: its
// content's own height, even when the grid row stretches the element taller. Absolutely
// positioned children (the add-task popover, the measurement layer) don't count.
function contentSpan(el: Element): number {
    const inFlow = [...el.children].filter((c) => getComputedStyle(c).position !== "absolute");
    const first = inFlow[0];
    const last = inFlow[inFlow.length - 1];
    if (!first || !last) return 0;
    return last.getBoundingClientRect().bottom - first.getBoundingClientRect().top;
}

// For each row with a measurement layer (see .kb-complete-measure), how many completed
// cards fit within the row's height as set by its feature label and other status
// columns, so a collapsed Complete column never makes the row taller.
export function measureFitCounts(grid: HTMLElement): Record<string, number> {
    const counts: Record<string, number> = {};
    for (const layer of grid.querySelectorAll<HTMLElement>(".kb-complete-measure")) {
        const cell = layer.parentElement;
        const rowKey = cell?.dataset.row;
        if (!cell || !rowKey) continue;
        const cs = getComputedStyle(cell);
        const chrome = verticalChrome(cs);
        // Cells are border-box: the content area their min-height leaves.
        let available = px(cs.minHeight) - chrome;
        const row = CSS.escape(rowKey);
        for (const other of grid.querySelectorAll(`.kb-cell[data-row="${row}"]:not(.kb-cell-complete)`)) {
            available = Math.max(available, contentSpan(other));
        }
        // The label cell has its own padding; convert its height to this cell's content area.
        const label = grid.querySelector(`.kb-feature-label[data-row="${row}"]`);
        if (label) {
            const labelHeight = contentSpan(label) + verticalChrome(getComputedStyle(label));
            available = Math.max(available, labelHeight - chrome);
        }
        const heights = [...layer.querySelectorAll(":scope > .task-card")].map(
            (el) => el.getBoundingClientRect().height,
        );
        const buttonHeight = layer.querySelector(".kb-show-more")?.getBoundingClientRect().height ?? 0;
        counts[rowKey] = fitCount(heights, px(cs.rowGap), buttonHeight, available);
    }
    return counts;
}

export function sameCounts(a: Record<string, number>, b: Record<string, number>): boolean {
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every((k) => a[k] === b[k]);
}
