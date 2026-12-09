# Auto-split from server.py — status endpoint.
from fastapi import APIRouter
from deps import *  # noqa: F401,F403 (shared config, models, helpers)

router = APIRouter()


@router.get("/")
async def root():
    return {"message": "Hello World"}
