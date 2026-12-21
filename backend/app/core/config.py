"""Application configuration via environment variables.

All settings are loaded from environment variables (or a .env file in development).
Uses pydantic-settings for validation and type safety.
"""

from functools import lru_cache
from typing import Literal

from pydantic import Field, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Application settings.

    All values come from environment variables. See `.env.example` for the
    full list of supported variables.
    """

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        case_sensitive=False,
        extra="ignore",
    )

    # Operational
    environment: Literal["development", "staging", "production"] = "development"
    sentry_dsn: str | None = None

    # Database
    database_url: str = Field(
        default="postgresql+asyncpg://monitor:monitor@postgres:5432/monitor_parlamentari",
        description="Async SQLAlchemy DSN.",
    )
    # Connections per process (see app/db/session.py). DB_POOL_SIZE /
    # DB_MAX_OVERFLOW in .env tune them without a release.
    db_pool_size: int = 5
    db_max_overflow: int = 3
    # Longest a query may run, in ms; 0 is no limit. Set on the API service
    # only (docker-compose.prod.yml): the jobs legitimately run long. A law
    # list a crawler asked for was found still running after 7.5 minutes
    # (2026-12-21), holding a core long after its request had given up.
    db_statement_timeout_ms: int = 0

    # Redis (used by RQ workers)
    redis_url: str = "redis://redis:6379/0"

    # Backend HTTP
    backend_host: str = "0.0.0.0"
    backend_port: int = 8000
    backend_log_level: str = "INFO"
    backend_cors_origins: str = "http://localhost:3000"

    @field_validator("backend_cors_origins")
    @classmethod
    def split_cors_origins(cls, v: str) -> str:
        """Keep as comma-separated string here; we split in main.py when registering middleware."""
        return v

    @property
    def cors_origins_list(self) -> list[str]:
        """List form of CORS origins."""
        return [o.strip() for o in self.backend_cors_origins.split(",") if o.strip()]

    # API access (app/core/api_access.py). The frontend's secret(s), sent as
    # X-HP-Key on its server-side requests; comma-separated so a key can be
    # rotated without downtime. Limits apply to everyone else.
    api_internal_keys: str = ""
    # False: count and log only. Turn on once the frontend sends its key.
    api_rate_limit_enforce: bool = False
    api_anon_per_minute: int = 300
    api_anon_per_hour: int = 5000
    api_key_per_hour: int = 3000

    # Auth (admin only — there is no public user system)
    secret_key: str = "change-me-in-production-please"
    access_token_expire_minutes: int = 60 * 8  # 8 hours

    # Expose Swagger / ReDoc publicly by default. The whole project
    # is open-data infrastructure under CC-BY 4.0 — hiding the
    # interactive API docs would contradict the mission and force
    # journalists / researchers to read the OpenAPI JSON by hand. Set
    # BACKEND_DOCS_PUBLIC=false to lock them down on a staging /
    # private instance where the visible UIs would otherwise leak
    # info during a partial deploy.
    backend_docs_public: bool = True

    # LLM provider for topic classification. ``keyword`` runs locally with
    # no API key — used as a fallback while we wire a real LLM in.
    llm_provider: Literal["mistral", "anthropic", "local_qwen", "keyword"] = "mistral"
    mistral_api_key: str | None = None
    anthropic_api_key: str | None = None
    qwen_base_url: str = "http://localhost:11434"
    # Mistral model id. On the free plan the per-model limits differ, and
    # some models get none: mistral-small / mistral-medium answer with a
    # 0 requests/minute limit and mistral-large with 403, while
    # ministral-14b is allowed (~30 requests/minute). Checked 2026-09-14.
    mistral_model: str = "ministral-14b-2512"
    # The strict second reading of "what it changes" tags. The small model
    # kept tags its own evidence contradicted ("autonomy for councils" as
    # "expands rights"); a tag shown as a fact gets the large one.
    law_text_verify_model: str = "mistral-large-latest"
    # "What changes for you" sentences per everyday situation: written in
    # Spanish and Catalan at once, so the large model (as for translations).
    law_profiles_model: str = "mistral-large-latest"
    # Deputies' asset declarations are scanned PDFs: Mistral's OCR model
    # reads them, then the large model fills the form's fields from that
    # text (app/ingest/congreso/assets.py).
    asset_ocr_model: str = "mistral-ocr-latest"
    asset_structure_model: str = "mistral-large-latest"
    # Minimum seconds between two LLM requests from one process (see
    # app/services/llm_http.py). The limit is PER MODEL, and the API states
    # it in its own headers (x-ratelimit-limit-req-minute):
    #
    #   ministral-14b     120/min  → 0.5 s
    #   mistral-small     100/min  → 0.65 s
    #   mistral-large      15/min  → 4.2 s   (a bulk run at 1/s gets 429 on
    #                                         every call, which is what
    #                                         happened on 2026-09-30)
    #
    # 2.1 s is a safe default for any of them; a bulk job sets
    # LLM_MIN_INTERVAL_S to match the model it is running with.
    llm_min_interval_s: float = 2.1

    # Email (alerts and double opt-in)
    email_provider: Literal["smtp", "mailgun", "resend", "listmonk"] = "smtp"
    smtp_host: str | None = None
    smtp_port: int = 587
    smtp_username: str | None = None
    smtp_password: str | None = None
    smtp_from_email: str = "noreply@example.org"
    smtp_from_name: str = "Monitor Parlamentari"

    # Listmonk newsletter integration
    listmonk_base_url: str | None = None
    listmonk_api_user: str | None = None
    listmonk_api_key: str | None = None
    listmonk_list_id: int | None = None

    @field_validator("listmonk_list_id", mode="before")
    @classmethod
    def empty_str_as_none_int(cls, v: object) -> object:
        # .env.example ships with `LISTMONK_LIST_ID=` (empty), which pydantic
        # would otherwise refuse to coerce into int|None. Treat blank as unset.
        if isinstance(v, str) and v.strip() == "":
            return None
        return v

    # External data sources.
    # The Congreso open data portal serves listing pages under /es/opendata/<section>
    # and static files under /webpublica/opendata/<section>/. We keep the host root
    # here and join the appropriate paths in the client.
    congreso_opendata_base_url: str = "https://www.congreso.es"
    congreso_user_agent: str = "monitor-parlamentari/0.1 (+https://example.org)"

    # Web Push (VAPID). Both keys are base64url-encoded raw EC P-256
    # parameters as required by RFC 8292. ``vapid_public_key`` is also
    # surfaced via /push/public-key for the browser. The ``vapid_subject``
    # must be a mailto: or https: URL identifying the application server
    # to the push service (see RFC 8292 §2.1).
    vapid_public_key: str | None = None
    vapid_private_key: str | None = None
    vapid_subject: str = "mailto:noreply@monitorparlamentari.cat"

    # Bluesky / AT Protocol publishing (optional growth channel).
    # When ``bluesky_enable`` is True the worker posts each newly-
    # ingested plenary vote as a short status linking back to the vote
    # detail page. Posts are factual only — title + URL — so Bluesky's
    # built-in OG card renderer becomes the visual. App-password auth
    # (not the main login password) per AT Protocol guidance; rotate
    # in the Bluesky account settings whenever needed.
    bluesky_enable: bool = False
    bluesky_handle: str | None = None
    bluesky_app_password: str | None = None
    bluesky_pds_url: str = "https://bsky.social"
    # Public URL of the frontend, embedded in each post so Bluesky can
    # fetch the OG card. Falls back to the canonical host.
    public_site_url: str = "https://www.holapolitica.org"

    @property
    def is_development(self) -> bool:
        return self.environment == "development"

    @property
    def is_production(self) -> bool:
        return self.environment == "production"


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    """Return cached singleton instance of Settings."""
    return Settings()
