import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import AgendaScreen from "./components/AgendaScreen";
import "./theme.css";
import "./root.css";

createRoot(document.getElementById("root")!).render(
    <StrictMode>
        <AgendaScreen />
    </StrictMode>,
);
