import { createContext, useCallback, useContext, useEffect, useMemo, useState, ReactNode } from "react";
import * as projectsApi from "@renderer/features/projects/projects.api";
import { Feature, Project } from "@renderer/types";
import useNow from "@renderer/hooks/useNow";
import useLatest from "@renderer/hooks/useLatest";
import useReportError from "@renderer/hooks/useReportError";
import useSyncedList from "@renderer/hooks/useSyncedList";
import { upsertById } from "@renderer/lib/collections";

type ProjectsContextValue = {
    projects: Project[];
    // False until the first project fetch has settled.
    projectsLoaded: boolean;
    // Resolves to the created project.
    addProject: (title: string, description: string, type: string | null) => Promise<Project>;
    updateProject: (id: string, data: projectsApi.ProjectUpdate) => Promise<void>;
    // Optimistic; rolls back and rethrows on failure.
    deleteProject: (id: string) => Promise<void>;

    notesByProjectId: Record<string, string>;
    loadNotes: (project_id: string) => Promise<void>;
    updateNotes: (project_id: string, notes: string) => Promise<void>;

    featuresByProjectId: Record<string, Feature[]>;
    loadFeatures: (project_id: string) => Promise<void>;
    addFeature: (project_id: string, name: string) => Promise<void>;
    // Optimistic; rolls back and rethrows on failure.
    renameFeature: (feature_id: string, name: string) => Promise<void>;
    // Optimistic; rolls back and rethrows on failure.
    deleteFeature: (feature_id: string) => Promise<void>;
    // Feature notes text isn't kept here (the notes drawer owns it); these keep the
    // loaded feature's notes_updated_at / has_notes current.
    loadFeatureNotes: (feature_id: string) => Promise<string>;
    updateFeatureNotes: (feature_id: string, notes: string) => Promise<void>;
};

const ProjectsContext = createContext<ProjectsContextValue | null>(null);

export function ProjectsProvider({ children }: { children: ReactNode }) {
    const { rows: projects, refresh, add, update, remove } = useSyncedList(projectsApi.getProjects);
    const [projectsLoaded, setProjectsLoaded] = useState(false);
    const [featuresByProjectId, setFeaturesByProjectId] = useState<Record<string, Feature[]>>({});
    const [notesByProjectId, setNotesByProjectId] = useState<Record<string, string>>({});
    const now = useNow(600000);
    const reportError = useReportError();
    // For rollback snapshots taken inside stable callbacks.
    const featuresRef = useLatest(featuresByProjectId);

    useEffect(() => {
        refresh()
            .catch((err) => reportError("Couldn't refresh projects", err))
            .finally(() => setProjectsLoaded(true));
    }, [now, refresh, reportError]);

    const addProject = useCallback(
        (title: string, description: string, type: string | null) =>
            add(() => projectsApi.addProject(title, description, type)),
        [add],
    );

    const updateProject = useCallback(
        (id: string, data: projectsApi.ProjectUpdate) => update(id, () => projectsApi.updateProject(id, data)),
        [update],
    );

    const deleteProject = useCallback((id: string) => remove(id, () => projectsApi.deleteProject(id)), [remove]);

    const loadNotes = useCallback(async (project_id: string) => {
        const notes = await projectsApi.getNotes(project_id);
        setNotesByProjectId((prev) => ({ ...prev, [project_id]: notes }));
    }, []);

    // The PUT returns the updated row, so only this project is refreshed.
    const updateNotes = useCallback(
        async (project_id: string, notes: string) => {
            await update(project_id, () => projectsApi.updateProject(project_id, { notes }));
            setNotesByProjectId((prev) => ({ ...prev, [project_id]: notes }));
        },
        [update],
    );

    const loadFeatures = useCallback(async (project_id: string) => {
        const features = await projectsApi.getFeatures(project_id);
        setFeaturesByProjectId((prev) => ({ ...prev, [project_id]: features }));
    }, []);

    const addFeature = useCallback(async (project_id: string, name: string) => {
        const created = await projectsApi.addFeature(project_id, name);
        setFeaturesByProjectId((prev) => ({ ...prev, [project_id]: upsertById(prev[project_id] ?? [], created) }));
    }, []);

    // Replace a feature wherever it's loaded; `when` guards against clobbering a
    // newer value (a later rename or a refetch).
    const patchFeature = useCallback(
        (feature_id: string, next: (f: Feature) => Feature, when: (f: Feature) => boolean = () => true) =>
            setFeaturesByProjectId((prev) => {
                const out = { ...prev };
                for (const [project_id, list] of Object.entries(prev)) {
                    if (list.some((f) => f.id === feature_id && when(f))) {
                        out[project_id] = list.map((f) => (f.id === feature_id ? next(f) : f));
                    }
                }
                return out;
            }),
        [],
    );

    const renameFeature = useCallback(
        async (feature_id: string, name: string) => {
            const patch = (next: (f: Feature) => Feature, when?: (f: Feature) => boolean) =>
                patchFeature(feature_id, next, when);
            const before = Object.values(featuresRef.current)
                .flat()
                .find((f) => f.id === feature_id);
            patch((f) => ({ ...f, name }));
            try {
                const saved = await projectsApi.updateFeature(feature_id, { name });
                patch(() => saved);
            } catch (err) {
                // Only the name: a notes save may have landed meanwhile.
                if (before)
                    patch(
                        (f) => ({ ...f, name: before.name }),
                        (f) => f.name === name,
                    );
                throw err;
            }
        },
        [featuresRef, patchFeature],
    );

    // Only the notes fields are patched, so an in-flight rename isn't undone.
    const patchNotesFields = useCallback(
        ({ id, notes_updated_at, has_notes }: Feature) =>
            patchFeature(id, (f) => ({ ...f, notes_updated_at, has_notes })),
        [patchFeature],
    );

    const loadFeatureNotes = useCallback(
        async (feature_id: string) => {
            const { feature, notes } = await projectsApi.getFeature(feature_id);
            patchNotesFields(feature);
            return notes;
        },
        [patchNotesFields],
    );

    const updateFeatureNotes = useCallback(
        async (feature_id: string, notes: string) => {
            patchNotesFields(await projectsApi.updateFeature(feature_id, { notes }));
        },
        [patchNotesFields],
    );

    const deleteFeature = useCallback(
        async (feature_id: string) => {
            const snapshot = featuresRef.current;
            const project_id = Object.keys(snapshot).find((p) => snapshot[p].some((f) => f.id === feature_id));
            if (project_id) {
                setFeaturesByProjectId((prev) => ({
                    ...prev,
                    [project_id]: (prev[project_id] ?? []).filter((f) => f.id !== feature_id),
                }));
            }
            try {
                await projectsApi.deleteFeature(feature_id);
            } catch (err) {
                // Re-insert just this feature so features added meanwhile survive.
                const before = project_id ? snapshot[project_id].find((f) => f.id === feature_id) : undefined;
                if (project_id && before) {
                    setFeaturesByProjectId((prev) => {
                        const current = prev[project_id] ?? [];
                        if (current.some((f) => f.id === feature_id)) return prev;
                        const order = snapshot[project_id].map((f) => f.id);
                        const restored = [...current, before].sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
                        return { ...prev, [project_id]: restored };
                    });
                }
                throw err;
            }
        },
        [featuresRef],
    );

    const value = useMemo(
        () => ({
            projects,
            projectsLoaded,
            addProject,
            updateProject,
            deleteProject,
            notesByProjectId,
            loadNotes,
            updateNotes,
            featuresByProjectId,
            loadFeatures,
            addFeature,
            renameFeature,
            deleteFeature,
            loadFeatureNotes,
            updateFeatureNotes,
        }),
        [
            projects,
            projectsLoaded,
            addProject,
            updateProject,
            deleteProject,
            notesByProjectId,
            loadNotes,
            updateNotes,
            featuresByProjectId,
            loadFeatures,
            addFeature,
            renameFeature,
            deleteFeature,
            loadFeatureNotes,
            updateFeatureNotes,
        ],
    );

    return <ProjectsContext.Provider value={value}>{children}</ProjectsContext.Provider>;
}

// eslint-disable-next-line react-refresh/only-export-components -- provider and hook share the private context; HMR reloads this file fully
export function useProjects(): ProjectsContextValue {
    const ctx = useContext(ProjectsContext);
    if (!ctx) throw new Error("useProjects must be used within ProjectsProvider");
    return ctx;
}
