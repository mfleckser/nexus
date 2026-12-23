import {
    dragEvent,
    expectSaved,
    expectShown,
    pickScope,
    resizeEvent,
    saved,
    seedEvent,
    type Shown,
} from "../calendar.ts";
import { api } from "../backend.ts";
import { TIMEZONE, weekDay } from "../dates.ts";
import { expect, test } from "../fixtures.ts";

const review: Shown = { title: "Review", day: 2, time: "3:00 PM – 4:00 PM" };
const savedReview = saved("Review", 2, "15:00", "16:00");

test("drag an event to another day and time", async ({ open }) => {
    await seedEvent("Lunch", 2, "12:00", "13:00");
    await seedEvent("Review", 2, "15:00", "16:00");
    const page = await open();

    await dragEvent(page, "Lunch", { days: 2, minutes: 90 });
    const shown = [review, { title: "Lunch", day: 4, time: "1:30 PM – 2:30 PM" }];
    await expectShown(page, shown);
    await expectSaved([savedReview, saved("Lunch", 4, "13:30", "14:30")]);

    await page.reload();
    await expectShown(page, shown);
});

test("resize an event by its bottom edge", async ({ open }) => {
    await seedEvent("Lunch", 2, "12:00", "13:00");
    await seedEvent("Review", 2, "15:00", "16:00");
    const page = await open();

    await resizeEvent(page, "Lunch", { minutes: 90 });
    await expectShown(page, [{ title: "Lunch", day: 2, time: "12:00 PM – 2:30 PM" }, review]);
    await expectSaved([saved("Lunch", 2, "12:00", "14:30"), savedReview]);
    await expect(page.getByRole("dialog")).toHaveCount(0); // a drag isn't also a click

    // Past its own start it stops at half an hour.
    await resizeEvent(page, "Lunch", { minutes: -240 });
    const shown = [{ title: "Lunch", day: 2, time: "12:00 PM – 12:30 PM" }, review];
    await expectShown(page, shown);
    await expectSaved([saved("Lunch", 2, "12:00", "12:30"), savedReview]);

    await page.reload();
    await expectShown(page, shown);
});

test("drag an all-day event to other days", async ({ open }) => {
    await api.createEvent({
        title: "Conference",
        start_at: weekDay(1).toISOString(),
        end_at: weekDay(3).toISOString(),
        all_day: true,
        timezone: TIMEZONE,
    });
    const page = await open();

    await dragEvent(page, "Conference", { days: 3 });
    const shown = [{ title: "Conference", day: 4, time: 2 }];
    await expectShown(page, shown);
    await expectSaved([{ title: "Conference", start: weekDay(4).toISOString(), end: weekDay(6).toISOString() }]);
    await expect(page.getByRole("dialog")).toHaveCount(0); // a drag isn't also a click

    await page.reload();
    await expectShown(page, shown);
});

// 10:00 on Monday to Friday; the tests grab Wednesday's.
const DAYS = [1, 2, 3, 4, 5];
const WEDNESDAY = 3;
const seedSeries = () => seedEvent("Standup", 1, "10:00", "11:00", "FREQ=DAILY;COUNT=5");
const TEN = "10:00 AM – 11:00 AM";

test("drag one event of a series", async ({ open }) => {
    await seedSeries();
    const page = await open();
    const at = (time: string) => DAYS.map((day) => ({ title: "Standup", day, time: day === WEDNESDAY ? time : TEN }));
    await expectShown(page, at(TEN));

    // Cancelling the prompt puts it back.
    await dragEvent(page, "Standup", { nth: DAYS.indexOf(WEDNESDAY), minutes: 180 });
    await expectShown(page, at("1:00 PM – 2:00 PM"));
    await page.getByRole("dialog", { name: "Edit recurring event" }).getByRole("button", { name: "Cancel" }).click();
    await expectShown(page, at(TEN));
    await expectSaved(DAYS.map((day) => saved("Standup", day, "10:00", "11:00")));

    await dragEvent(page, "Standup", { nth: DAYS.indexOf(WEDNESDAY), minutes: 180 });
    await pickScope(page, "This event");
    await expectSaved(
        DAYS.map((day) =>
            day === WEDNESDAY ? saved("Standup", day, "13:00", "14:00") : saved("Standup", day, "10:00", "11:00"),
        ),
    );
    await expectShown(page, at("1:00 PM – 2:00 PM"));

    await page.reload();
    await expectShown(page, at("1:00 PM – 2:00 PM"));
});

test("resize an event of a series and the ones after it", async ({ open }) => {
    await seedSeries();
    const page = await open();
    const at = (time: string) => DAYS.map((day) => ({ title: "Standup", day, time: day >= WEDNESDAY ? time : TEN }));
    await expectShown(page, at(TEN));

    await resizeEvent(page, "Standup", { nth: DAYS.indexOf(WEDNESDAY), minutes: 60 });
    await pickScope(page, "This and following events");
    await expectSaved(DAYS.map((day) => saved("Standup", day, "10:00", day >= WEDNESDAY ? "12:00" : "11:00")));
    await expectShown(page, at("10:00 AM – 12:00 PM"));

    await page.reload();
    await expectShown(page, at("10:00 AM – 12:00 PM"));
});
