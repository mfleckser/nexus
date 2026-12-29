import { resolve } from "node:path";
import type { Locator, Page } from "playwright-core";

/** CSS pixels from the window's top-left corner. */
export interface Region {
    x: number;
    y: number;
    width: number;
    height: number;
}

/**
 * Saves a PNG of `crop` (a selector, locator or region; the whole window if omitted)
 * and returns its absolute path. Creates the folder if needed.
 */
export async function screenshot(page: Page, path: string, crop?: string | Locator | Region): Promise<string> {
    const options = { path: resolve(path), type: "png", animations: "disabled" } as const;
    if (crop === undefined) await page.screenshot(options);
    else if (typeof crop === "string") await page.locator(crop).screenshot(options);
    else if ("width" in crop) await page.screenshot({ ...options, clip: crop });
    else await crop.screenshot(options);
    return options.path;
}
