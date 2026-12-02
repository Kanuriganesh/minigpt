import asyncio
import os
from dotenv import load_dotenv
from supabase import Client, create_client

load_dotenv()


class ConversationMemoryStore:
    def __init__(self, max_dialogue_turns: int = 6) -> None:
        supabase_url = os.getenv("SUPABASE_URL")
        supabase_service_key = os.getenv("SUPABASE_SERVICE_ROLE_KEY")

        # Fail fast at startup rather than losing messages silently mid-session
        if not supabase_url or not supabase_service_key:
            raise RuntimeError(
                "SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set in backend/.env"
            )

        # Each turn has 1 user prompt and 1 assistant reply
        self.max_retained_messages = max_dialogue_turns * 2
        self.messages_table = "minigpt_chat_messages"
        self.supabase_admin: Client = create_client(
            supabase_url, supabase_service_key
        )

    def _query_sliding_window_sync(self, session_id: str) -> list[dict[str, str]]:
        # Fetch the newest N rows in descending order, then reverse them so the
        # LLM receives chronological context without scanning older history.
        window_response = (
            self.supabase_admin.table(self.messages_table)
            .select("role, content")
            .eq("session_id", session_id)
            .order("id", desc=True)
            .limit(self.max_retained_messages)
            .execute()
        )
        newest_first_rows = window_response.data or []
        return [
            {"role": row["role"], "content": row["content"]}
            for row in reversed(newest_first_rows)
        ]

    def _query_full_transcript_sync(self, session_id: str) -> list[dict[str, str]]:
        # Return the complete ordered thread when the browser loads a session
        transcript_response = (
            self.supabase_admin.table(self.messages_table)
            .select("role, content")
            .eq("session_id", session_id)
            .order("id", desc=False)
            .execute()
        )
        ordered_rows = transcript_response.data or []
        return [
            {"role": row["role"], "content": row["content"]}
            for row in ordered_rows
        ]

    def _query_all_sessions_sync(self) -> list[dict[str, str]]:
        # Group stored rows by session_id and use the first user message as the title
        rows_response = (
            self.supabase_admin.table(self.messages_table)
            .select("session_id, role, content, created_at, id")
            .order("id", desc=False)
            .limit(1000)
            .execute()
        )
        all_rows = rows_response.data or []
        sessions_index: dict[str, dict[str, object]] = {}

        for row in all_rows:
            sid = row["session_id"]
            if sid not in sessions_index:
                sessions_index[sid] = {
                    "session_id": sid,
                    "title": "New conversation",
                    "updated_at": row["created_at"],
                    "last_id": row["id"],
                    "has_user_title": False,
                }

            session_entry = sessions_index[sid]
            session_entry["updated_at"] = row["created_at"]
            session_entry["last_id"] = row["id"]

            if not session_entry["has_user_title"] and row["role"] == "user":
                cleaned_title = row["content"].strip().replace("\n", " ")
                session_entry["title"] = (
                    f"{cleaned_title[:42]}..."
                    if len(cleaned_title) > 42
                    else cleaned_title
                )
                session_entry["has_user_title"] = True

        ordered_sessions = sorted(
            sessions_index.values(),
            key=lambda item: int(item["last_id"]),
            reverse=True,
        )
        return [
            {
                "session_id": str(item["session_id"]),
                "title": str(item["title"]),
                "updated_at": str(item["updated_at"]),
            }
            for item in ordered_sessions
        ]

    def _insert_completed_turn_sync(
        self, session_id: str, user_prompt: str, assistant_reply: str
    ) -> None:
        turn_rows = [
            {
                "session_id": session_id,
                "role": "user",
                "content": user_prompt,
            },
            {
                "session_id": session_id,
                "role": "assistant",
                "content": assistant_reply,
            },
        ]
        self.supabase_admin.table(self.messages_table).insert(turn_rows).execute()

    def _delete_session_rows_sync(self, session_id: str) -> None:
        (
            self.supabase_admin.table(self.messages_table)
            .delete()
            .eq("session_id", session_id)
            .execute()
        )

    async def fetch_recent_dialogue(self, session_id: str) -> list[dict[str, str]]:
        return await asyncio.to_thread(
            self._query_sliding_window_sync, session_id
        )

    async def fetch_session_transcript(
        self, session_id: str
    ) -> list[dict[str, str]]:
        return await asyncio.to_thread(
            self._query_full_transcript_sync, session_id
        )

    async def list_all_sessions(self) -> list[dict[str, str]]:
        return await asyncio.to_thread(self._query_all_sessions_sync)

    async def record_completed_turn(
        self, session_id: str, user_prompt: str, assistant_reply: str
    ) -> None:
        await asyncio.to_thread(
            self._insert_completed_turn_sync,
            session_id,
            user_prompt,
            assistant_reply,
        )

    async def delete_session(self, session_id: str) -> None:
        await asyncio.to_thread(self._delete_session_rows_sync, session_id)