import type { Feature as ApiFeature, FeatureSummary, Project as ApiProject, ProjectSummary } from "@nexus/shared";
import { Feature, Project, ProjectType } from "@renderer/types";
import { api, parseDate, parseNullableDate } from "@renderer/lib/api";

// Fields a PUT may change.
export type ProjectUpdate = Partial<
    Pick<Project, "title" | "description" | "type" | "status" | "show_tasks_in_main_view"> & { notes: string }
>;

// Single-row responses also carry notes (and created_via). Rows don't keep
// either: the notes editors own the text, and the app doesn't read created_via.
function parseProject(raw: ProjectSummary | ApiProject): Project {
    const { notes, created_via, ...p } = raw as ApiProject;
    return {
        ...p,
        created_at: parseDate(p.created_at),
        updated_at: parseDate(p.updated_at),
        notes_updated_at: parseNullableDate(p.notes_updated_at),
    };
}

function parseFeature(raw: FeatureSummary | ApiFeature): Feature {
    const { notes, created_via, ...f } = raw as ApiFeature;
    return {
        ...f,
        created_at: parseDate(f.created_at),
        updated_at: parseDate(f.updated_at),
        notes_updated_at: parseNullableDate(f.notes_updated_at),
    };
}

export async function getProjects(): Promise<Project[]> {
    const raw = await api.listProjects();
    return raw.map(parseProject);
}

export async function getNotes(projectId: string): Promise<string> {
    const raw = await api.getProjectNotes(projectId);
    return raw.notes ?? "";
}

export async function addProject(title: string, description: string, type: ProjectType | null): Promise<Project> {
    return parseProject(await api.createProject({ title, description, type }));
}

// Resolves to the updated row.
export async function updateProject(id: string, data: ProjectUpdate): Promise<Project> {
    return parseProject(await api.updateProject(id, data));
}

export function deleteProject(id: string): Promise<unknown> {
    return api.deleteProject(id);
}

export async function getFeatures(projectId: string): Promise<Feature[]> {
    const raw = await api.listFeatures(projectId);
    return raw.map(parseFeature);
}

// Resolves to the created row.
export async function addFeature(projectId: string, name: string): Promise<Feature> {
    return parseFeature(await api.createFeature(projectId, { name }));
}

// One feature with its notes text ("" when null).
export async function getFeature(featureId: string): Promise<{ feature: Feature; notes: string }> {
    const raw = await api.getFeature(featureId);
    return { feature: parseFeature(raw), notes: raw.notes ?? "" };
}

// Resolves to the updated row.
export async function updateFeature(
    featureId: string,
    data: { name?: string; notes?: string | null },
): Promise<Feature> {
    return parseFeature(await api.updateFeature(featureId, data));
}

export function deleteFeature(featureId: string): Promise<unknown> {
    return api.deleteFeature(featureId);
}
