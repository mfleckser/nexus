import { createContext, useCallback, useContext, useEffect, useMemo, useState, ReactNode } from "react";
import * as projectsApi from "@renderer/features/projects/projects.api";
import { Feature, Project, ProjectType } from "@renderer/types";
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
    addProject: (title: string, description: string, type: ProjectType | null) => Promise<Project>;
    updateProject: (id: string, data: projectsApi.ProjectUpdate) => Promise<void>;
    // Optimistic; rolls back and rethrows on failure.
    deleteProject: (id: string) => Promise<void>;

    // Notes text isn't kept here (the notes panel owns it); save it with updateProject.
    loadProjectNotes: (projectId: string) => Promise<string>;

    featuresByProjectId: Record<string, Feature[]>;
    loadFeatures: (projectId: string) => Promise<void>;
    addFeature: (projectId: string, name: string) => Promise<void>;
    // Optimistic; rolls back and rethrows on failure.
    renameFeature: (featureId: string, name: string) => Promise<void>;
    // Optimistic; rolls back and rethrows on failure.
    deleteFeature: (featureId: string) => Promise<void>;
    // Feature notes text isn't kept here (the notes drawer owns it); these keep the
    // loaded feature's notes_updated_at / has_notes current.
    loadFeatureNotes: (featureId: string) => Promise<string>;
    updateFeatureNotes: (featureId: string, notes: string) => Promise<void>;
};

const ProjectsContext = createContext<ProjectsContextValue | null>(null);

export function ProjectsProvider({ children }: { children: ReactNode }) {
    const { rows: projects, refresh, add, update, remove } = useSyncedList(projectsApi.getProjects);
    const [projectsLoaded, setProjectsLoaded] = useState(false);
    const [featuresByProjectId, setFeaturesByProjectId] = useState<Record<string, Feature[]>>({});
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
        (title: string, description: string, type: ProjectType | null) =>
            add(() => projectsApi.addProject(title, description, type)),
        [add],
    );

    const updateProject = useCallback(
        (id: string, data: projectsApi.ProjectUpdate) => update(id, () => projectsApi.updateProject(id, data)),
        [update],
    );

    const deleteProject = useCallback((id: string) => remove(id, () => projectsApi.deleteProject(id)), [remove]);

    const loadFeatures = useCallback(async (projectId: string) => {
        const features = await projectsApi.getFeatures(projectId);
        setFeaturesByProjectId((prev) => ({ ...prev, [projectId]: features }));
    }, []);

    const addFeature = useCallback(async (projectId: string, name: string) => {
        const created = await projectsApi.addFeature(projectId, name);
        setFeaturesByProjectId((prev) => ({ ...prev, [projectId]: upsertById(prev[projectId] ?? [], created) }));
    }, []);

    // Replace a feature wherever it's loaded; `when` guards against clobbering a
    // newer value (a later rename or a refetch).
    const patchFeature = useCallback(
        (featureId: string, next: (f: Feature) => Feature, when: (f: Feature) => boolean = () => true) =>
            setFeaturesByProjectId((prev) => {
                const out = { ...prev };
                for (const [projectId, list] of Object.entries(prev)) {
                    if (list.some((f) => f.id === featureId && when(f))) {
                        out[projectId] = list.map((f) => (f.id === featureId ? next(f) : f));
                    }
                }
                return out;
            }),
        [],
    );

    const renameFeature = useCallback(
        async (featureId: string, name: string) => {
            const patch = (next: (f: Feature) => Feature, when?: (f: Feature) => boolean) =>
                patchFeature(featureId, next, when);
            const before = Object.values(featuresRef.current)
                .flat()
                .find((f) => f.id === featureId);
            patch((f) => ({ ...f, name }));
            try {
                const saved = await projectsApi.updateFeature(featureId, { name });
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
        async (featureId: string) => {
            const { feature, notes } = await projectsApi.getFeature(featureId);
            patchNotesFields(feature);
            return notes;
        },
        [patchNotesFields],
    );

    const updateFeatureNotes = useCallback(
        async (featureId: string, notes: string) => {
            patchNotesFields(await projectsApi.updateFeature(featureId, { notes }));
        },
        [patchNotesFields],
    );

    const deleteFeature = useCallback(
        async (featureId: string) => {
            const snapshot = featuresRef.current;
            const projectId = Object.keys(snapshot).find((p) => snapshot[p].some((f) => f.id === featureId));
            if (projectId) {
                setFeaturesByProjectId((prev) => ({
                    ...prev,
                    [projectId]: (prev[projectId] ?? []).filter((f) => f.id !== featureId),
                }));
            }
            try {
                await projectsApi.deleteFeature(featureId);
            } catch (err) {
                // Re-insert just this feature so features added meanwhile survive.
                const before = projectId ? snapshot[projectId].find((f) => f.id === featureId) : undefined;
                if (projectId && before) {
                    setFeaturesByProjectId((prev) => {
                        const current = prev[projectId] ?? [];
                        if (current.some((f) => f.id === featureId)) return prev;
                        const order = snapshot[projectId].map((f) => f.id);
                        const restored = [...current, before].sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
                        return { ...prev, [projectId]: restored };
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
            loadProjectNotes: projectsApi.getNotes,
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
