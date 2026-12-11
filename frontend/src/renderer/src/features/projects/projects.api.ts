import { Feature, Project } from "@renderer/types";
import { api, parseDate, parseNullableDate, Wire } from "@renderer/lib/api";

// Fields a PUT may change.
export type ProjectUpdate = Partial<
    Pick<Project, "title" | "description" | "type" | "status" | "show_tasks_in_main_view"> & { notes: string }
>;

// Single-row responses also carry the notes text, which the rows don't keep (the
// notes editors own it).
type WithNotes<T> = Wire<T> & { notes?: string | null };

function parseProject({ notes, ...p }: WithNotes<Project>): Project {
    return {
        ...p,
        created_at: parseDate(p.created_at),
        updated_at: parseDate(p.updated_at),
        notes_updated_at: parseNullableDate(p.notes_updated_at),
    };
}

function parseFeature({ notes, ...f }: WithNotes<Feature>): Feature {
    return {
        ...f,
        created_at: parseDate(f.created_at),
        updated_at: parseDate(f.updated_at),
        notes_updated_at: parseNullableDate(f.notes_updated_at),
    };
}

async function getProjects(): Promise<Project[]> {
    const raw = await api.get<Wire<Project>[]>("/projects");
    return raw.map(parseProject);
}

async function getNotes(project_id: string): Promise<string> {
    const raw = await api.get<{ notes: string | null }>(`/projects/${project_id}/notes`);
    return raw.notes ?? "";
}

async function addProject(title: string, description: string, type: string | null): Promise<Project> {
    return parseProject(await api.post<Wire<Project>>("/projects", { title, description, type }));
}

// Resolves to the updated row.
async function updateProject(id: string, data: ProjectUpdate): Promise<Project> {
    return parseProject(await api.put<WithNotes<Project>>(`/projects/${id}`, data));
}

function deleteProject(id: string): Promise<unknown> {
    return api.delete(`/projects/${id}`);
}

async function getFeatures(project_id: string): Promise<Feature[]> {
    const raw = await api.get<WithNotes<Feature>[]>(`/projects/${project_id}/features`);
    return raw.map(parseFeature);
}

// Resolves to the created row.
async function addFeature(project_id: string, name: string): Promise<Feature> {
    return parseFeature(await api.post<WithNotes<Feature>>(`/projects/${project_id}/features`, { name }));
}

// One feature with its notes text ("" when null).
async function getFeature(feature_id: string): Promise<{ feature: Feature; notes: string }> {
    const raw = await api.get<WithNotes<Feature>>(`/features/${feature_id}`);
    return { feature: parseFeature(raw), notes: raw.notes ?? "" };
}

// Resolves to the updated row.
async function updateFeature(feature_id: string, data: { name?: string; notes?: string | null }): Promise<Feature> {
    return parseFeature(await api.put<WithNotes<Feature>>(`/features/${feature_id}`, data));
}

function deleteFeature(feature_id: string): Promise<unknown> {
    return api.delete(`/features/${feature_id}`);
}

export {
    getProjects,
    getNotes,
    addProject,
    updateProject,
    deleteProject,
    getFeatures,
    addFeature,
    getFeature,
    updateFeature,
    deleteFeature,
};
