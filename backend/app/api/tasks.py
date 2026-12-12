from flask import Blueprint, request

from app.services.task_service import create_task, delete_task, get_task, list_tasks, update_task
from app.validation import json_body

tasks_bp = Blueprint("tasks", __name__)


@tasks_bp.get("/tasks")
def list_all():
    return list_tasks(request.args)


@tasks_bp.post("/tasks")
def create():
    return create_task(json_body()), 201


@tasks_bp.get("/tasks/<task_id>")
def show(task_id):
    return get_task(task_id)


@tasks_bp.put("/tasks/<task_id>")
def update(task_id):
    return update_task(task_id, json_body())


@tasks_bp.delete("/tasks/<task_id>")
def delete(task_id):
    return delete_task(task_id)
