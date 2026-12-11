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

export async function getProjects(): Promise<Project[]> {
    const raw = await api.get<Wire<Project>[]>("/projects");
    return raw.map(parseProject);
}

export async function getNotes(projectId: string): Promise<string> {
    const raw = await api.get<{ notes: string | null }>(`/projects/${projectId}/notes`);
    return raw.notes ?? "";
}

export async function addProject(title: string, description: string, type: string | null): Promise<Project> {
    return parseProject(await api.post<Wire<Project>>("/projects", { title, description, type }));
}

// Resolves to the updated row.
export async function updateProject(id: string, data: ProjectUpdate): Promise<Project> {
    return parseProject(await api.put<WithNotes<Project>>(`/projects/${id}`, data));
}

export function deleteProject(id: string): Promise<unknown> {
    return api.delete(`/projects/${id}`);
}

export async function getFeatures(projectId: string): Promise<Feature[]> {
    const raw = await api.get<WithNotes<Feature>[]>(`/projects/${projectId}/features`);
    return raw.map(parseFeature);
}

// Resolves to the created row.
export async function addFeature(projectId: string, name: string): Promise<Feature> {
    return parseFeature(await api.post<WithNotes<Feature>>(`/projects/${projectId}/features`, { name }));
}

// One feature with its notes text ("" when null).
export async function getFeature(featureId: string): Promise<{ feature: Feature; notes: string }> {
    const raw = await api.get<WithNotes<Feature>>(`/features/${featureId}`);
    return { feature: parseFeature(raw), notes: raw.notes ?? "" };
}

// Resolves to the updated row.
export async function updateFeature(
    featureId: string,
    data: { name?: string; notes?: string | null },
): Promise<Feature> {
    return parseFeature(await api.put<WithNotes<Feature>>(`/features/${featureId}`, data));
}

export function deleteFeature(featureId: string): Promise<unknown> {
    return api.delete(`/features/${featureId}`);
}
