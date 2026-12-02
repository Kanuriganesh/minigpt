import json
import os
from collections.abc import AsyncGenerator
from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from conversation_memory_store import ConversationMemoryStore
from groq_stream_client import GroqStreamClient

load_dotenv()

chat_api = FastAPI(title="MiniGPT Streaming API", version="1.0.0")

# Read comma-separated frontend origins (e.g., localhost locally + Vercel in production)
raw_allowed_origins = os.getenv("ALLOWED_ORIGINS", "http://localhost:3000")
allowed_origins_list = [
    origin.strip().rstrip("/")
    for origin in raw_allowed_origins.split(",")
    if origin.strip()
]

chat_api.add_middleware(
    CORSMiddleware,
    allow_origins=allowed_origins_list,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

dialogue_memory = ConversationMemoryStore(max_dialogue_turns=6)
stream_engine = GroqStreamClient()


class IncomingChatPayload(BaseModel):
    session_id: str = Field(..., min_length=1, max_length=120)
    user_prompt: str = Field(..., min_length=1, max_length=8000)
    model: str | None = Field(default=None, max_length=120)


@chat_api.get("/health")
def check_service_health() -> dict[str, object]:
    return {
        "status": "online",
        "active_model": stream_engine.primary_model,
        "available_models": stream_engine.model_fallback_order,
    }


@chat_api.get("/sessions")
async def list_saved_sessions() -> dict[str, object]:
    sessions = await dialogue_memory.list_all_sessions()
    return {"sessions": sessions}


@chat_api.get("/sessions/{session_id}")
async def read_session_history(session_id: str) -> dict[str, object]:
    saved_messages = await dialogue_memory.fetch_session_transcript(session_id)
    return {
        "session_id": session_id,
        "messages": saved_messages,
    }


@chat_api.delete("/sessions/{session_id}")
async def wipe_session_history(session_id: str) -> dict[str, str]:
    await dialogue_memory.delete_session(session_id)
    return {"status": "cleared", "session_id": session_id}


@chat_api.post("/chat/stream")
async def stream_chat_turn(payload: IncomingChatPayload) -> StreamingResponse:
    cleaned_prompt = payload.user_prompt.strip()
    if not cleaned_prompt:
        raise HTTPException(status_code=400, detail="user_prompt cannot be blank")

    recent_dialogue = await dialogue_memory.fetch_recent_dialogue(
        payload.session_id
    )

    async def publish_sse_tokens() -> AsyncGenerator[str, None]:
        accumulated_reply_chunks: list[str] = []
        try:
            async for token_fragment in stream_engine.stream_response_chunks(
                recent_dialogue,
                cleaned_prompt,
                preferred_model=payload.model,
            ):
                accumulated_reply_chunks.append(token_fragment)
                sse_frame = json.dumps({"token": token_fragment})
                yield f"data: {sse_frame}\n\n"

            complete_assistant_reply = "".join(accumulated_reply_chunks)
            if complete_assistant_reply.strip():
                await dialogue_memory.record_completed_turn(
                    payload.session_id,
                    cleaned_prompt,
                    complete_assistant_reply,
                )

            yield f"data: {json.dumps({'done': True})}\n\n"

        except Exception as stream_failure:
            failure_frame = json.dumps({"error": str(stream_failure)})
            yield f"data: {failure_frame}\n\n"

    return StreamingResponse(
        publish_sse_tokens(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )