import { useMemo, useState } from "react";
import { API_ORIGIN } from "../api";
import { useAgendaData } from "../data/useAgendaData";
import useNow from "../hooks/useNow";
import { buildAgenda, type AgendaItem, type AgendaSection } from "../lib/agenda";
import { formatShortDate } from "../lib/format";
import { EventRow, TaskRow } from "./AgendaRows";
import ConnectionBanner from "./ConnectionBanner";
import PullToRefresh from "./PullToRefresh";
import QuickAddSheet from "./QuickAddSheet";
import "./agendaScreen.css";
import "./spinner.css";

export default function AgendaScreen() {
    const now = useNow();
    const data = useAgendaData();
    const [openSections, setOpenSections] = useState<ReadonlySet<string>>(new Set());
    const [adding, setAdding] = useState(false);

    const agenda = useMemo(
        () => buildAgenda(data.tasks, data.events, now, data.hiddenProjectIds),
        [data.tasks, data.events, now, data.hiddenProjectIds],
    );
    const toggleSection = (key: string) =>
        setOpenSections((prev) => {
            const next = new Set(prev);
            if (!next.delete(key)) next.add(key);
            return next;
        });

    const renderItem = (item: AgendaItem, section: AgendaSection) =>
        item.kind === "event" ? (
            <EventRow key={item.key} event={item.event} day={section.day ?? now} />
        ) : (
            <TaskRow
                key={item.key}
                task={item.task}
                showDate={section.day === null}
                canWrite={data.canWrite}
                onToggle={(task) => data.setTaskComplete(task.id, task.status !== "complete")}
            />
        );

    return (
        <div className="agenda-screen">
            <header className="agenda-header">
                <h1>Agenda</h1>
                <span className="agenda-date">{formatShortDate(now)}</span>
            </header>
            <ConnectionBanner
                connection={data.connection}
                hasData={data.hasData}
                fetchedAt={data.fetchedAt}
                now={now}
                origin={API_ORIGIN}
                onRetry={data.refresh}
            />
            {!data.hasData ? (
                <div className="agenda-placeholder">
                    {data.connection === "loading" && <div className="spinner" role="progressbar" />}
                </div>
            ) : (
                <PullToRefresh refreshing={data.refreshing} onRefresh={data.pullToRefresh}>
                    {agenda.map((section) => {
                        const open = openSections.has(section.key);
                        return (
                            <section key={section.key}>
                                <SectionHeader
                                    section={section}
                                    open={open}
                                    onToggle={() => toggleSection(section.key)}
                                />
                                {/* Collapsed sections keep their header but list no rows. */}
                                {(!section.collapsible || open) &&
                                    section.items.map((item) => renderItem(item, section))}
                                {section.key === "day:0" && section.items.length === 0 && (
                                    <p className="agenda-empty">Nothing scheduled</p>
                                )}
                            </section>
                        );
                    })}
                    <div className="agenda-end" />
                </PullToRefresh>
            )}
            {data.error && (
                <div className="agenda-toast" role="alert">
                    <button type="button" onClick={data.dismissError}>
                        {data.error}
                    </button>
                </div>
            )}
            <button
                type="button"
                className="agenda-fab"
                onClick={() => setAdding(true)}
                disabled={!data.canWrite}
                aria-label="Quick add"
            >
                +
            </button>
            {/* Mounted only while open, so every open starts from a fresh form. */}
            {adding && (
                <QuickAddSheet
                    canWrite={data.canWrite}
                    now={now}
                    onClose={() => setAdding(false)}
                    onAddTask={data.createTask}
                    onAddEvent={data.createEvent}
                />
            )}
        </div>
    );
}

function SectionHeader({ section, open, onToggle }: { section: AgendaSection; open: boolean; onToggle: () => void }) {
    const content = (
        <>
            <span className={section.tone === "danger" ? "agenda-section-title danger" : "agenda-section-title"}>
                {section.collapsible ? `${open ? "▾" : "▸"} ${section.title}` : section.title}
            </span>
            {section.subtitle && <span className="agenda-section-subtitle">{section.subtitle}</span>}
            {(section.collapsible || section.tone === "danger") && (
                <span className="agenda-section-count">{section.items.length}</span>
            )}
        </>
    );
    if (!section.collapsible) return <div className="agenda-section-header">{content}</div>;
    return (
        <button
            type="button"
            className="agenda-section-header"
            onClick={onToggle}
            aria-expanded={open}
            aria-label={`${section.title}, ${section.items.length} tasks`}
        >
            {content}
        </button>
    );
}
