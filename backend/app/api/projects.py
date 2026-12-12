from flask import Blueprint

from app.services import project_service as ps
from app.validation import json_body

projects_bp = Blueprint("projects", __name__)


@projects_bp.get("/projects")
def list_projects():
    return ps.get_all_projects()


@projects_bp.post("/projects")
def create():
    return ps.create_project(json_body()), 201


@projects_bp.get("/projects/<project_id>/notes")
def get_notes(project_id):
    return ps.get_project_notes(project_id)


@projects_bp.get("/projects/<project_id>")
def show(project_id):
    return ps.get_project(project_id)


@projects_bp.put("/projects/<project_id>")
def update(project_id):
    return ps.update_project(project_id, json_body())


@projects_bp.delete("/projects/<project_id>")
def delete(project_id):
    return ps.delete_project(project_id)


@projects_bp.get("/projects/<project_id>/features")
def list_features(project_id):
    return ps.get_project_features(project_id)


@projects_bp.post("/projects/<project_id>/features")
def add_feature(project_id):
    return ps.create_feature(project_id, json_body()), 201


@projects_bp.get("/features/<feature_id>")
def show_feature(feature_id):
    return ps.get_feature(feature_id)


@projects_bp.put("/features/<feature_id>")
def edit_feature(feature_id):
    return ps.update_feature(feature_id, json_body())


@projects_bp.delete("/features/<feature_id>")
def remove_feature(feature_id):
    return ps.delete_feature(feature_id)
