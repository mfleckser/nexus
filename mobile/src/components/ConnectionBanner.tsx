import type { Connection } from "../data/useAgendaData";
import { formatUpdatedAt } from "../lib/format";
import "./connectionBanner.css";

type Props = {
    connection: Connection;
    hasData: boolean;
    fetchedAt: Date | null;
    now: Date;
    origin: string;
    onRetry: () => void;
};

// Shown while the backend can't be reached: the agenda is the last fetched
// copy and nothing can be changed.
export default function ConnectionBanner({ connection, hasData, fetchedAt, now, origin, onRetry }: Props) {
    if (connection !== "offline") return null;
    const detail =
        hasData && fetchedAt
            ? `${formatUpdatedAt(fetchedAt, now)}. Read-only until Nexus is back.`
            : `Can't reach ${origin}. Nothing saved on this phone yet.`;
    return (
        <div className="connection-banner" role="alert">
            <div className="connection-text">
                <div className="connection-title">Offline</div>
                <div className="connection-detail">{detail}</div>
            </div>
            <button type="button" className="connection-retry" onClick={onRetry}>
                Retry
            </button>
        </div>
    );
}
