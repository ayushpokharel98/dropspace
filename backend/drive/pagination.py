from __future__ import annotations

import base64
import binascii
import hashlib
import json
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Sequence
from uuid import UUID

from django.core import signing
from django.db.models import F, Q, QuerySet
from rest_framework.exceptions import ValidationError

CURSOR_SALT = "dropspace-cursor-v1"
MAX_CURSOR_LENGTH = 2048


@dataclass(frozen=True)
class CursorField:
    field: str
    desc: bool = False
    nulls_last: bool = False


@dataclass(frozen=True)
class CursorPage:
    items: list[Any]
    next_cursor: str | None
    has_more: bool
    page_size: int

    def to_meta(self) -> dict[str, Any]:
        return {
            "next_cursor": self.next_cursor,
            "has_more": self.has_more,
            "page_size": self.page_size,
        }


FOLDER_NAME_SPEC: tuple[CursorField, ...] = (
    CursorField("name", desc=False),
    CursorField("id", desc=False),
)
FILE_CREATED_SPEC: tuple[CursorField, ...] = (
    CursorField("created_at", desc=True),
    CursorField("id", desc=True),
)
FILE_UPDATED_SPEC: tuple[CursorField, ...] = (
    CursorField("updated_at", desc=True),
    CursorField("id", desc=True),
)
TRASHED_SPEC: tuple[CursorField, ...] = (
    CursorField("trashed_at", desc=True, nulls_last=True),
    CursorField("id", desc=True),
)
FOLDER_TREE_SPEC: tuple[CursorField, ...] = (
    CursorField("is_root", desc=True),
    CursorField("name", desc=False),
    CursorField("id", desc=False),
)
SHARE_LINK_SPEC: tuple[CursorField, ...] = (
    CursorField("created_at", desc=True),
    CursorField("id", desc=True),
)
USER_SHARE_SPEC: tuple[CursorField, ...] = (
    CursorField("created_at", desc=True),
    CursorField("id", desc=True),
)
USER_SEARCH_SPEC: tuple[CursorField, ...] = (
    CursorField("username", desc=False),
    CursorField("id", desc=False),
)


def compute_filter_context_hash(filters: dict[str, Any]) -> str:
    """Return a short deterministic fingerprint of active query filters."""
    canonical = json.dumps(
        {k: str(v or "") for k, v in sorted(filters.items())},
        separators=(",", ":"),
        sort_keys=True,
    ).encode("utf-8")
    return hashlib.sha256(canonical).hexdigest()[:16]


def parse_page_size(
    request,
    *,
    default: int = 50,
    max_size: int = 100,
    param: str = "page_size",
) -> int:
    raw = request.query_params.get(param)
    if raw is None or raw == "":
        return default
    try:
        value = int(raw)
    except (TypeError, ValueError) as exc:
        raise ValidationError({param: "Must be a positive integer."}) from exc
    if value < 1:
        raise ValidationError({param: "Must be at least 1."})
    return min(value, max_size)


def parse_dual_target(request, *, param: str = "target") -> str | None:
    raw = (request.query_params.get(param) or "").strip().lower()
    if not raw:
        return None
    if raw not in {"folders", "files"}:
        raise ValidationError({param: "Must be either 'folders' or 'files'."})
    return raw


def _serialize_cursor_value(value: Any) -> dict[str, Any]:
    if value is None:
        return {"t": "null", "v": None}
    if isinstance(value, bool):
        return {"t": "bool", "v": value}
    if isinstance(value, datetime):
        return {"t": "dt", "v": value.isoformat()}
    if isinstance(value, UUID):
        return {"t": "uuid", "v": str(value)}
    if isinstance(value, int):
        return {"t": "int", "v": value}
    if isinstance(value, str):
        return {"t": "str", "v": value}
    raise TypeError(f"Unsupported cursor value type: {type(value)!r}")


def _deserialize_cursor_value(entry: Any) -> Any:
    if not isinstance(entry, dict) or "t" not in entry or "v" not in entry:
        raise ValueError("Invalid cursor entry structure.")
    tag = entry["t"]
    val = entry["v"]
    if tag == "null":
        if val is not None:
            raise ValueError("Invalid null cursor value.")
        return None
    if tag == "bool":
        if not isinstance(val, bool):
            raise ValueError("Invalid bool cursor value.")
        return val
    if tag == "dt":
        if not isinstance(val, str):
            raise ValueError("Invalid datetime cursor value.")
        return datetime.fromisoformat(val)
    if tag == "uuid":
        if not isinstance(val, str):
            raise ValueError("Invalid uuid cursor value.")
        return UUID(val)
    if tag == "int":
        if isinstance(val, bool) or not isinstance(val, int):
            raise ValueError("Invalid int cursor value.")
        return val
    if tag == "str":
        if not isinstance(val, str):
            raise ValueError("Invalid str cursor value.")
        return val
    raise ValueError(f"Unknown cursor tag: {tag!r}")


def encode_cursor(
    instance: Any,
    spec: Sequence[CursorField],
    *,
    context_key: str | None = None,
) -> str:
    payload: dict[str, Any] = {
        "k": [_serialize_cursor_value(getattr(instance, cf.field)) for cf in spec],
        "s": [
            f"{cf.field}:{'d' if cf.desc else 'a'}{'n' if cf.nulls_last else ''}"
            for cf in spec
        ],
    }
    if context_key is not None:
        payload["c"] = context_key

    raw = json.dumps(payload, separators=(",", ":")).encode("utf-8")
    encoded = base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")
    return signing.Signer(salt=CURSOR_SALT).sign(encoded)


def decode_cursor(
    raw_cursor: str,
    spec: Sequence[CursorField],
    *,
    param_name: str = "cursor",
    context_key: str | None = None,
) -> tuple[Any, ...]:
    if not raw_cursor or not isinstance(raw_cursor, str):
        raise ValidationError({param_name: "Invalid pagination cursor."})
    if len(raw_cursor) > MAX_CURSOR_LENGTH:
        raise ValidationError({param_name: "Invalid pagination cursor."})

    try:
        unsigned = signing.Signer(salt=CURSOR_SALT).unsign(raw_cursor)
    except signing.BadSignature as exc:
        raise ValidationError({param_name: "Invalid pagination cursor."}) from exc

    padded = unsigned + "=" * (-len(unsigned) % 4)
    try:
        decoded_bytes = base64.urlsafe_b64decode(padded.encode("ascii"))
        payload = json.loads(decoded_bytes.decode("utf-8"))
    except (
        UnicodeEncodeError,
        UnicodeDecodeError,
        binascii.Error,
        json.JSONDecodeError,
    ) as exc:
        raise ValidationError({param_name: "Invalid pagination cursor."}) from exc

    if not isinstance(payload, dict):
        raise ValidationError({param_name: "Invalid pagination cursor."})

    expected_sig = [
        f"{cf.field}:{'d' if cf.desc else 'a'}{'n' if cf.nulls_last else ''}"
        for cf in spec
    ]
    raw_values = payload.get("k")
    sig = payload.get("s")
    if (
        not isinstance(raw_values, list)
        or not isinstance(sig, list)
        or sig != expected_sig
        or len(raw_values) != len(spec)
    ):
        raise ValidationError({param_name: "Invalid pagination cursor."})

    if context_key is not None and payload.get("c") != context_key:
        raise ValidationError(
            {param_name: "Pagination cursor does not match the active filters."}
        )

    try:
        return tuple(_deserialize_cursor_value(item) for item in raw_values)
    except ValueError as exc:
        raise ValidationError({param_name: "Invalid pagination cursor."}) from exc


def _build_order_by(spec: Sequence[CursorField]) -> list[Any]:
    expressions = []
    for cf in spec:
        expr = F(cf.field)
        nulls_last = True if cf.nulls_last else None
        if cf.desc:
            expressions.append(expr.desc(nulls_last=nulls_last))
        else:
            expressions.append(expr.asc(nulls_last=nulls_last))
    return expressions


def _build_keyset_filter(
    spec: Sequence[CursorField],
    values: Sequence[Any],
) -> Q:
    """
    Construct a lexicographical SQL WHERE clause for rows strictly after `values`
    under the ordering defined by `spec`.
    """
    combined = Q()
    eq_prefix = Q()

    for cf, val in zip(spec, values):
        if cf.nulls_last:
            if val is None:
                eq_prefix &= Q(**{f"{cf.field}__isnull": True})
                continue
            cmp_lookup = f"{cf.field}__lt" if cf.desc else f"{cf.field}__gt"
            strict_after = Q(**{cmp_lookup: val}) | Q(**{f"{cf.field}__isnull": True})
            combined |= eq_prefix & strict_after
            eq_prefix &= Q(**{cf.field: val})
        else:
            if val is None:
                eq_prefix &= Q(**{f"{cf.field}__isnull": True})
                continue
            cmp_lookup = f"{cf.field}__lt" if cf.desc else f"{cf.field}__gt"
            strict_after = Q(**{cmp_lookup: val})
            combined |= eq_prefix & strict_after
            eq_prefix &= Q(**{cf.field: val})

    return combined


def paginate_queryset_cursor(
    qs: QuerySet,
    *,
    spec: Sequence[CursorField],
    cursor: str | None,
    page_size: int,
    cursor_param: str = "cursor",
    context_key: str | None = None,
) -> CursorPage:
    ordered_qs = qs.order_by(*_build_order_by(spec))

    if cursor:
        cursor_values = decode_cursor(
            cursor,
            spec,
            param_name=cursor_param,
            context_key=context_key,
        )
        keyset_q = _build_keyset_filter(spec, cursor_values)
        ordered_qs = ordered_qs.filter(keyset_q)

    rows = list(ordered_qs[: page_size + 1])
    has_more = len(rows) > page_size
    items = rows[:page_size]
    next_cursor = (
        encode_cursor(items[-1], spec, context_key=context_key)
        if (has_more and items)
        else None
    )

    return CursorPage(
        items=items,
        next_cursor=next_cursor,
        has_more=has_more,
        page_size=page_size,
    )
