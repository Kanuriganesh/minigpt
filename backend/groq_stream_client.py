import asyncio
import os
from collections.abc import AsyncGenerator
from dotenv import load_dotenv
from openai import APIStatusError, AsyncOpenAI

load_dotenv()


class GroqStreamClient:
    def __init__(self) -> None:
        groq_api_key = os.getenv("GROQ_API_KEY")
        if not groq_api_key:
            raise RuntimeError("GROQ_API_KEY is missing from backend/.env")

        configured_models = os.getenv(
            "GROQ_MODELS",
            "qwen/qwen3.8-27b,openai/gpt-oss-120b,openai/gpt-oss-20b",
        )
        self.model_fallback_order = [
            model_name.strip()
            for model_name in configured_models.split(",")
            if model_name.strip()
        ]
        self.primary_model = self.model_fallback_order[0]
        self.assistant_persona = os.getenv(
            "SYSTEM_PROMPT",
            "You are MiniGPT, a clear, accurate, and helpful assistant. "
            "Use earlier conversation turns to keep answers consistent.",
        )

        self.groq_client = AsyncOpenAI(
            api_key=groq_api_key,
            base_url="https://api.groq.com/openai/v1",
        )

    def _resolve_model_order(self, preferred_model: str | None) -> list[str]:
        # Place the user's selected model first while retaining the remaining
        # configured models as automatic fallbacks on 429/503 spikes.
        if preferred_model and preferred_model in self.model_fallback_order:
            remaining_backups = [
                model_id
                for model_id in self.model_fallback_order
                if model_id != preferred_model
            ]
            return [preferred_model, *remaining_backups]
        return self.model_fallback_order

    async def stream_response_chunks(
        self,
        prior_turns: list[dict[str, str]],
        latest_user_prompt: str,
        preferred_model: str | None = None,
    ) -> AsyncGenerator[str, None]:
        dialogue_messages = [
            {"role": "system", "content": self.assistant_persona},
            *prior_turns,
            {"role": "user", "content": latest_user_prompt},
        ]
        candidate_models = self._resolve_model_order(preferred_model)

        for model_index, selected_model in enumerate(candidate_models):
            emitted_any_token = False
            try:
                token_stream = await self.groq_client.chat.completions.create(
                    model=selected_model,
                    messages=dialogue_messages,
                    temperature=0.7,
                    stream=True,
                )

                async for stream_chunk in token_stream:
                    first_choice = (
                        stream_chunk.choices[0] if stream_chunk.choices else None
                    )
                    token_text = (
                        first_choice.delta.content if first_choice else None
                    )
                    if token_text:
                        emitted_any_token = True
                        yield token_text
                return

            except APIStatusError as groq_error:
                has_backup_model = model_index < len(candidate_models) - 1
                is_temporary_busy = groq_error.status_code in {429, 503}

                if is_temporary_busy and has_backup_model and not emitted_any_token:
                    continue
                raise


if __name__ == "__main__":
    async def run_smoke_test() -> None:
        stream_client = GroqStreamClient()
        async for token in stream_client.stream_response_chunks(
            [], "Say hello to Ganesh in one short sentence."
        ):
            print(token, end="", flush=True)
        print("\n90% ENGINE READY!")

    asyncio.run(run_smoke_test())