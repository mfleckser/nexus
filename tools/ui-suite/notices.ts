import { expect, type Page } from "@playwright/test";

/**
 * Waits for an error notice, then checks that it's the only error the app has logged
 * since the last call, and empties `appErrors`.
 */
export async function expectNotice(page: Page, appErrors: string[], title: string, detail: string | RegExp) {
    await expect(page.getByRole("alert").filter({ hasText: title }).filter({ hasText: detail })).toBeVisible();
    await expect.poll(() => appErrors, { message: "errors the app logged" }).toEqual([expect.stringContaining(title)]);
    appErrors.length = 0;
}
