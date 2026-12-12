import {
    SidebarIcon,
    Home as HomeIcon,
    FolderKanban,
    Dumbbell,
    CircleDollarSign,
    Bot,
    type LucideIcon,
} from "lucide-react";
import { useState } from "react";
import { Link, NavLink } from "react-router-dom";
import logo from "@renderer/assets/logo.png";
import "./sidebar.css";

// Items without `to` are placeholders for pillars not built yet; they go Home.
const NAV_ITEMS: { label: string; icon: LucideIcon; to?: string; end?: boolean }[] = [
    { label: "Home", icon: HomeIcon, to: "/", end: true },
    { label: "Projects", icon: FolderKanban, to: "/projects" },
    { label: "Fitness", icon: Dumbbell },
    { label: "Finances", icon: CircleDollarSign },
    { label: "AI Assistance", icon: Bot },
];

function Sidebar(): React.JSX.Element {
    const [shown, setShown] = useState(false);

    return (
        <aside className={`sidebar ${shown ? "expanded" : "collapsed"}`}>
            <div className="sidebar-top">
                {shown && (
                    <div className="sidebar-brand">
                        <img src={logo} alt="Nexus logo" className="sidebar-logo" />
                        <span className="sidebar-title">Nexus</span>
                    </div>
                )}
                <button
                    type="button"
                    className="sidebar-toggle"
                    aria-label="Toggle sidebar"
                    onClick={() => setShown((prev) => !prev)}
                >
                    <SidebarIcon size={18} />
                </button>
            </div>
            <nav className="sidebar-nav">
                {NAV_ITEMS.map(({ label, icon: Icon, to, end }) => {
                    const content = (
                        <>
                            <Icon size={18} className="sidebar-link-icon" />
                            <span className="sidebar-link-label">{label}</span>
                        </>
                    );
                    return to ? (
                        <NavLink key={label} to={to} end={end} className="sidebar-link">
                            {content}
                        </NavLink>
                    ) : (
                        <Link key={label} to="/" className="sidebar-link">
                            {content}
                        </Link>
                    );
                })}
            </nav>
        </aside>
    );
}

export default Sidebar;
