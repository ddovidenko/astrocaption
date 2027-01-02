"""SQLite persistence via the standard-library ``sqlite3`` module.

One short-lived connection per operation (WAL mode), which keeps the solver task and
request handlers independent without a shared-connection lock.
"""

from __future__ import annotations

import hashlib
import json
import logging
import re
import sqlite3
from collections.abc import Callable, Collection, Iterable, Iterator, Mapping, Sequence
from contextlib import contextmanager
from dataclasses import dataclass, replace
from datetime import date
from pathlib import Path
from typing import Literal, NamedTuple, Protocol, get_args

from pydantic import BaseModel, ValidationError

from .ai.prices import Usage
from .catalog.collections import CollectionKey
from .collection_index import Entry, entries_for, entries_in_frame
from .models import (
    Annotations,
    Calibration,
    ImageRecord,
    Label,
    ObjectKind,
    OverviewJobState,
    OverviewRow,
    SolveHints,
    SolveObject,
    SolveStatus,
    StyleConfig,
    utcnow_iso,
    validate_dropping_bad_fields,
)
from .objects import classify, kind_of
from .tags import trimmed

log = logging.getLogger(__name__)

#: Rows per page when the caller does not say (SPEC § 8); the API clamps to 1..100.
PAGE_LIMIT = 24


def _ids_condition(filter: ListFilter) -> tuple[list[str], list[object]]:
    """`filter`'s id set as a WHERE fragment. Unlike the other filters the set is a moment's
    answer (the images whose gallery copies are not ready, #333): a row can leave it between
    two pages, so it narrows a page but never decides whether a cursor is a row of the list."""
    if filter.ids is None:
        return [], []
    chosen = sorted(filter.ids)
    return [f"id IN ({', '.join('?' * len(chosen))})" if chosen else "0"], list(chosen)


@dataclass(frozen=True)
class BulkTags:
    """What `Database.tag_matching` found: the photos its filter gives, those whose telescope
    or site changes, and those whose title is shortened."""

    matched: int
    changed: int
    trimmed: int
    #: Which photos, and what becomes of each (`_seen`).
    seen: str = ""

    @property
    def counts(self) -> tuple[int, int, int]:
        return (self.matched, self.changed, self.trimmed)


@dataclass(frozen=True)
class BulkPublished:
    """What `Database.publish_matching` found: the photos its filter gives, those it changes,
    and those it leaves, by reason."""

    matched: int
    changed: int
    unsolved: int = 0
    unexported: int = 0
    already: int = 0
    changed_ids: tuple[str, ...] = ()
    seen: str = ""

    @property
    def counts(self) -> tuple[int, int, int, int, int]:
        return (self.matched, self.changed, self.unsolved, self.unexported, self.already)


@dataclass(frozen=True)
class BulkDeleted:
    """What `Database.delete_many` found: how many of the named photos exist, and how many of
    those are published."""

    matched: int
    published: int
    deleted_ids: tuple[str, ...] = ()
    seen: str = ""

    @property
    def counts(self) -> tuple[int, int]:
        return (self.matched, self.published)


_FILES_TO_GO = "INSERT OR IGNORE INTO deleted_files (image_id) VALUES (?)"


class CountsMoved(Exception):
    """A bulk write found other numbers, or other photos, than the ones it was to hold to."""


class _Counted(Protocol):
    @property
    def seen(self) -> str: ...

    @property
    def counts(self) -> tuple[int, ...]: ...


def _seen(lines: Iterable[str]) -> str:
    """A mark of which photos a bulk count found and what the write would do to each (#524).
    Two counts with the same numbers over different photos (one left the filter while
    another entered it) differ in it, and so does the same photo with another outcome."""
    return hashlib.sha256("\n".join(lines).encode()).hexdigest()[:32]


def _moved(expect: _Counted | None, found: _Counted) -> bool:
    """Whether a write is to be refused: its numbers are not the ones it was confirmed with,
    or they are and the photos behind them are not. An ``expect`` without the mark (a page
    loaded before there was one) is held to the numbers alone."""
    if expect is None:
        return False
    return expect.counts != found.counts or (expect.seen != "" and expect.seen != found.seen)


class UnknownCursor(LookupError):
    """``before`` names no row of the list being paged: deleted after the caller saw it, outside
    the list's filters, or (for a visitor) unpublished."""


class ImagePage(NamedTuple):
    items: list[ImageRecord]
    #: The id to pass as ``before`` for the next page, or None when this is the last one.
    next: str | None


class Neighbourhood(NamedTuple):
    """Where one image stands in a filtered gallery list, and the rows next to it (#303)."""

    #: Nearest first, at most ``reach`` each way. Newer rows come before it in the list.
    newer: list[ImageRecord]
    older: list[ImageRecord]
    #: Its place in the list, the newest row being 1.
    position: int
    total: int


class EntryPhoto(NamedTuple):
    """One row of the catalogue index with the image it belongs to (#302)."""

    collection: str
    designation: str
    image: ImageRecord


class PageDecoration(NamedTuple):
    """What the list endpoint adds to one of its rows (#226)."""

    object_count: int
    #: The stored annotations' ``content_hash``, or None while the image has none saved.
    content_hash: str | None


#: What makes a row a gallery row (SPEC § 5.5): published and currently solved. The list, the
#: sitemap and the head tags share it so they cannot drift (#187).
_GALLERY_CONDS = ("published = 1", "solve_status = ?")
_GALLERY_VALUES = (SolveStatus.SOLVED.value,)
_GALLERY_WHERE = " AND ".join(_GALLERY_CONDS)

#: What makes an image a photo of the catalogue entries indexed for it (#302): a failed or
#: running re-solve keeps the rows of its last labels, and is not a photo of them until it is
#: solved again. The `entry` list filter and the Catalogues figures share it.
_SOLVED_COND = f"solve_status = '{SolveStatus.SOLVED.value}'"


def _marks(values: list[str]) -> str:
    """``?, ?, ?`` for an ``IN`` clause over ``values`` (a list, so a lone string cannot be
    mistaken for its characters)."""
    return ", ".join("?" for _ in values)


ListStatus = Literal["solving", "failed", "solved"]
"""The owner's status chip: ``solving`` is every row the Images page polls (pending too)."""


@dataclass(frozen=True)
class ListFilter:
    """What narrows a paged list (SPEC § 8). An empty ``q`` and None filters mean "everything";
    the gallery endpoint declares only the public fields (``q``, ``kind``, ``since``, ``until``)
    and never sets the owner's two. ``since`` and ``until`` are upload days in UTC, both
    inclusive."""

    q: str = ""
    status: ListStatus | None = None
    published: bool | None = None
    kind: ObjectKind | None = None
    since: date | None = None
    until: date | None = None
    #: One catalogue entry (#302): only images whose index holds it.
    entry: Entry | None = None
    #: Only these images (#333: the ones the tile worker names). None narrows nothing; an
    #: empty set matches no row. Read by `Database.list_images` alone, which is the only
    #: caller ever handed one: the gallery's list, its neighbours and the counts ignore it.
    ids: frozenset[str] | None = None
    #: The telescopes and the sites whose names ``q`` matches (#510): the search also finds
    #: the photos that carry one of them. The names live in the config, so the caller resolves
    #: them (`tags.named_ids`); with an empty ``q`` they narrow and widen nothing. The
    #: owner's list sets them for every name; the gallery's list and its neighbours only for
    #: a kind the owner shows to visitors, so a hidden name can never be searched for.
    equipment_ids: frozenset[str] = frozenset()
    site_ids: frozenset[str] = frozenset()


#: The whole list, unfiltered (the frozen dataclass makes one shared instance safe).
NO_FILTER = ListFilter()


def fold(text: str) -> str:
    """The search form of a title, a catalogue name or a query: case-folded (Unicode, not
    SQLite's ASCII ``LOWER``) with every whitespace run removed, so "m27", "M 27" and "M  27"
    are the same string. Registered on every connection as the SQL function ``fold``."""
    return "".join(text.casefold().split())


def fold_names(catalog_names_json: str) -> str:
    """``fold`` of every name in an ``objects.catalog_names`` cell, newline-separated so a
    query cannot bridge two names. Registered as the SQL function ``fold_names``. A cell that
    is not a JSON list (never written by this code) folds to nothing rather than failing the
    whole query."""
    try:
        names = json.loads(catalog_names_json)
    except ValueError:
        return ""
    if not isinstance(names, list):
        return ""
    return "\n".join(fold(n) for n in names if isinstance(n, str))


#: The rows a solve is still running on: what the worker resumes and the owner polls.
_BUSY_STATUSES = (SolveStatus.PENDING.value, SolveStatus.SOLVING.value)

#: One of these per `ListFilter.status`, over `images.solve_status`.
_STATUS_CONDITIONS: dict[ListStatus, tuple[str, tuple[object, ...]]] = {
    "solving": ("solve_status IN (?, ?)", _BUSY_STATUSES),
    "failed": ("solve_status = ?", (SolveStatus.FAILED.value,)),
    "solved": ("solve_status = ?", (SolveStatus.SOLVED.value,)),
}

_SEARCH_TERMS = (
    "instr(fold(title), ?) > 0 OR EXISTS ("
    "SELECT 1 FROM objects o WHERE o.image_id = images.id"
    " AND instr(fold_names(o.catalog_names), ?) > 0)"
)


def _search_condition(filter: ListFilter, needle: str) -> tuple[str, list[object]]:
    """The search's one WHERE fragment: the title, an object's name, or a tag whose name the
    query matched (`ListFilter.equipment_ids`). Ids are bound, never written into the SQL."""
    terms = [_SEARCH_TERMS]
    values: list[object] = [needle, needle]
    for column, chosen in (("equipment_id", filter.equipment_ids), ("site_id", filter.site_ids)):
        if chosen:
            ids = sorted(chosen)
            terms.append(f"{column} IN ({_marks(ids)})")
            values.extend(ids)
    return f"({' OR '.join(terms)})", values


#: An image with at least one stored object of the kind (schema 8); none at all matches nothing.
_KIND_CONDITION = "EXISTS (SELECT 1 FROM objects o WHERE o.image_id = images.id AND o.kind = ?)"


#: The catalogues in the order their entries are listed on a gallery card (#535).
_COLLECTION_RANK: dict[str, int] = {key: i for i, key in enumerate(get_args(CollectionKey))}

#: The day a card names (#535): the day the photo was taken when its file says, else the
#: day of the upload (``created_at`` is an ISO stamp that starts with its UTC day).
_SHOWN_DAY = "COALESCE(NULLIF(taken_on, ''), substr(created_at, 1, 10))"


def _filter_conditions(filter: ListFilter) -> tuple[list[str], list[object]]:
    """The WHERE fragments and their parameters for `filter`, in a fixed order. Not its id
    set: that one is `_ids_condition`, which a list applies after its cursor check."""
    conds: list[str] = []
    values: list[object] = []
    if filter.status is not None:
        cond, params = _STATUS_CONDITIONS[filter.status]
        conds.append(cond)
        values.extend(params)
    if filter.published is not None:
        conds.append("published = ?")
        values.append(1 if filter.published else 0)
    if filter.kind is not None:
        conds.append(_KIND_CONDITION)
        values.append(filter.kind)
    # The day a card names (`_SHOWN_DAY`) is "YYYY-MM-DD", so string compares bound it, both
    # ends inclusive. Ordering stays on rowid (#214), these only select.
    if filter.since is not None:
        conds.append(f"{_SHOWN_DAY} >= ?")
        values.append(filter.since.isoformat())
    if filter.until is not None:
        conds.append(f"{_SHOWN_DAY} <= ?")
        values.append(filter.until.isoformat())
    if filter.entry is not None:
        conds.append(
            "EXISTS (SELECT 1 FROM collection_entries ce WHERE ce.image_id = images.id"
            " AND ce.collection = ? AND ce.designation = ? AND ce.labelled = 1)"
        )
        conds.append(_SOLVED_COND)
        values.extend(filter.entry)
    # Last: SQLite tests the terms in this order, and the search's two Python functions cost
    # more per row than everything above.
    needle = fold(filter.q)
    if needle:
        search, found = _search_condition(filter, needle)
        conds.append(search)
        values.extend(found)
    return conds, values


SCHEMA_VERSION = 15

# What each Claude response cost (#385), one row per response: the month's budget is held to
# the sum. `at` is UTC as `utcnow_iso` writes it, so strings compare as times. `image_id` is
# no foreign key: the spend stays on the books after its image is deleted. `estimated` marks a
# cost that stands in for a response that reported no usage; `completed` marks the response
# that finished an overview.
_AI_USAGE_TABLE = """CREATE TABLE IF NOT EXISTS ai_usage (
    id                 INTEGER PRIMARY KEY,
    at                 TEXT NOT NULL,
    image_id           TEXT,
    model              TEXT NOT NULL,
    input_tokens       INTEGER NOT NULL DEFAULT 0,
    cache_write_tokens INTEGER NOT NULL DEFAULT 0,
    cache_read_tokens  INTEGER NOT NULL DEFAULT 0,
    output_tokens      INTEGER NOT NULL DEFAULT 0,
    searches           INTEGER NOT NULL DEFAULT 0,
    cost_usd           REAL NOT NULL,
    estimated          INTEGER NOT NULL DEFAULT 0,
    completed          INTEGER NOT NULL DEFAULT 0
)"""
_AI_USAGE_INDEX = "CREATE INDEX IF NOT EXISTS ai_usage_at ON ai_usage (at)"


# The AI overview of each image (#385): the text visitors read (the columns from `labels_key`
# on, NULL until one was written) beside the state of the newest job for it. One row holds
# both, so a job that waits or fails never takes a readable text away. `failure` is a fixed
# code. The queue is the `queued` rows, oldest first, which is why it survives a restart.
_AI_OVERVIEWS_TABLE = """CREATE TABLE IF NOT EXISTS ai_overviews (
    image_id     TEXT PRIMARY KEY REFERENCES images (id) ON DELETE CASCADE,
    state        TEXT NOT NULL,
    queued_at    TEXT,
    not_before   TEXT,
    attempts     INTEGER NOT NULL DEFAULT 0,
    failure      TEXT,
    job_key      TEXT,
    labels_key   TEXT,
    markdown     TEXT,
    blocks_json  TEXT,
    sources_json TEXT,
    model        TEXT,
    web_search   INTEGER,
    written_at   TEXT
)"""
_AI_OVERVIEWS_INDEX = (
    "CREATE INDEX IF NOT EXISTS ai_overviews_queue ON ai_overviews (state, queued_at)"
)
_OVERVIEW_LIGHT = (
    "image_id, state, queued_at, not_before, attempts, failure, job_key, labels_key, model,"
    " web_search, written_at"
)


# The photos whose row is gone and whose files may still be on disk (#524). A delete writes
# the id here in the transaction that removes the row, and takes it out once the folders are
# gone; what a restart in between leaves is removed at the next start. Only ever ids the
# owner deleted: a folder that merely has no row (a restored database) is never touched.
_DELETED_FILES_TABLE = """CREATE TABLE IF NOT EXISTS deleted_files (
    image_id TEXT PRIMARY KEY
)"""


def _migrate_12_exported_labels(conn: sqlite3.Connection) -> None:
    """Add ``images.exported_labels_json`` (#385) unless it is there: the older steps' tests
    rewind a current database, which keeps the newer columns."""
    columns = {r["name"] for r in conn.execute("PRAGMA table_info(images)")}
    if "exported_labels_json" not in columns:
        conn.execute("ALTER TABLE images ADD COLUMN exported_labels_json TEXT")


def _migrate_13_tags(conn: sqlite3.Connection) -> None:
    """Add ``images.equipment_id`` and ``images.site_id`` (#510), each unless it is there (see
    ``_migrate_12_exported_labels``). Every existing photo starts with neither."""
    columns = {r["name"] for r in conn.execute("PRAGMA table_info(images)")}
    for column in ("equipment_id", "site_id"):
        if column not in columns:
            conn.execute(f"ALTER TABLE images ADD COLUMN {column} TEXT")


def _migrate_15_taken_on(conn: sqlite3.Connection) -> None:
    """Add ``images.taken_on`` (#535) unless it is there (see ``_migrate_12_exported_labels``).
    Every existing photo starts unread, NULL: the start-up pass reads each file once."""
    columns = {r["name"] for r in conn.execute("PRAGMA table_info(images)")}
    if "taken_on" not in columns:
        conn.execute("ALTER TABLE images ADD COLUMN taken_on TEXT")


# Statements that bring an existing database from version N-1 to N.
def _migrate_7_rehash_current_exports(conn: sqlite3.Connection) -> None:
    """Schema 7 widens ``content_hash`` to the objects' names (#217). An export whose recorded
    hash matched the old formula (style and labels only) was current: re-stamp it with the new
    one, so no owner finds every export "out of date" after an upgrade. A stale one stays as it
    is; a row without a layout cannot be re-hashed and stays as it is too. The catalogue stamps
    are cleared so the startup backfill revisits every image once and applies the names-only
    merges the previous build held back (additive; the labels do not move)."""
    rows = conn.execute(
        "SELECT i.id, i.exported_hash, a.style_json, a.labels_json FROM images i"
        " JOIN annotations a ON a.image_id = i.id WHERE i.exported_hash IS NOT NULL"
    ).fetchall()
    for row in rows:
        old = hashlib.sha256(f"{row['style_json']}\n{row['labels_json']}".encode()).hexdigest()[:32]
        if row["exported_hash"] != old:
            continue
        new = content_hash(row["style_json"], row["labels_json"], _names_text(conn, row["id"]))
        conn.execute("UPDATE images SET exported_hash = ? WHERE id = ?", (new, row["id"]))
    conn.execute("UPDATE images SET objects_catalog = NULL")


def _migrate_8_classify_objects(conn: sqlite3.Connection) -> None:
    """Schema 8 stores each object's Objects-tab kind (#189) so the list can filter on it. The
    column defaults to ``other``; every existing row is classified once, by the same pass that
    re-checks them at every start."""
    conn.execute("ALTER TABLE objects ADD COLUMN kind TEXT NOT NULL DEFAULT 'other'")
    _reclassify(conn)


def _reclassify(conn: sqlite3.Connection) -> int:
    """Rewrite every stored ``kind`` that differs from what `classify` says today and return how
    many rows moved. The caller owns the transaction."""
    rows = conn.execute("SELECT image_id, id, catalog_names, type, kind FROM objects").fetchall()
    moved = [(kind, r["image_id"], r["id"]) for r in rows if (kind := _kind_of_row(r)) != r["kind"]]
    conn.executemany("UPDATE objects SET kind = ? WHERE image_id = ? AND id = ?", moved)
    return len(moved)


def _kind_of_row(row: sqlite3.Row) -> ObjectKind:
    """`classify` for a stored object row. A names cell this code never writes (not a JSON list
    of names, or an empty one) is ``other`` with a warning: one odd row must not roll the
    migration back and keep the server from starting."""
    try:
        names = json.loads(row["catalog_names"])
        if not isinstance(names, list) or not names or not all(isinstance(n, str) for n in names):
            raise ValueError("not a list of names")
    except ValueError:
        log.warning(
            "object kinds: could not classify object %s of image %s (its names cell is not a"
            " JSON list of names); stored as other",
            row["id"],
            row["image_id"],
        )
        return "other"
    return classify(row["type"], names)


# A row with ``labelled = 1`` means: this image has an enabled label on an object that carries
# this designation, or on one at the same spot (`collection_index.entries_for`); that is what
# "photographed" counts. With ``labelled = 0`` the object is in the image but no such label is
# on (#307): told to the owner, never counted, never shown to a visitor. Nothing about
# publication or solve status is stored; the queries join ``images`` for that.
_COLLECTION_ENTRIES_TABLE = """
CREATE TABLE IF NOT EXISTS collection_entries (
    image_id    TEXT NOT NULL REFERENCES images (id) ON DELETE CASCADE,
    collection  TEXT NOT NULL,
    designation TEXT NOT NULL,
    labelled    INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY (image_id, collection, designation)
)"""
_COLLECTION_ENTRIES_INDEX = (
    "CREATE INDEX IF NOT EXISTS collection_entries_by_entry"
    " ON collection_entries (collection, designation)"
)


def _stored_entries(conn: sqlite3.Connection, image_id: str) -> dict[tuple[str, str], bool]:
    """One image's index rows: ``(collection, designation)`` to whether it is labelled."""
    rows = conn.execute(
        "SELECT collection, designation, labelled FROM collection_entries WHERE image_id = ?",
        (image_id,),
    )
    return {(r["collection"], r["designation"]): bool(r["labelled"]) for r in rows}


def _text(cell: object) -> str:
    """A stored TEXT cell selected ``CAST(... AS BLOB)``, decoded here: sqlite3 raises on a cell
    that is not UTF-8 while fetching it, with the cell's contents in the message."""
    if not isinstance(cell, bytes):
        raise TypeError("not a text cell")
    return cell.decode("utf-8")


def _objects_and_labels(
    conn: sqlite3.Connection, image_id: str
) -> tuple[list[SolveObject], list[Label]]:
    """An image's stored objects and labels, read tolerantly: what this code never writes (a
    names cell that is not a list of names, a cell that is not UTF-8) is left out with a
    warning, by image id and never by content."""
    objects: list[SolveObject] = []
    unreadable = 0
    rows = conn.execute(
        # Every column is cast: a cell of the wrong type must not fail the fetch.
        "SELECT CAST(id AS INTEGER) AS id, CAST(catalog_names AS BLOB) AS names,"
        " CAST(type AS BLOB) AS type, CAST(x AS REAL) AS x, CAST(y AS REAL) AS y,"
        " CAST(radius AS REAL) AS radius FROM objects WHERE image_id = ?",
        (image_id,),
    ).fetchall()
    for row in rows:
        try:
            objects.append(
                SolveObject(
                    id=row["id"],
                    catalog_names=json.loads(_text(row["names"])),
                    type=_text(row["type"]),
                    x=row["x"],
                    y=row["y"],
                    radius=row["radius"],
                )
            )
        except (ValueError, TypeError, RecursionError):
            unreadable += 1
    if unreadable:
        log.warning(
            "catalogue index: %d object(s) of image %s could not be read and are left out",
            unreadable,
            image_id,
        )
    row = conn.execute(
        "SELECT CAST(labels_json AS BLOB) AS labels FROM annotations WHERE image_id = ?",
        (image_id,),
    ).fetchone()
    if row is None:
        return objects, []
    try:
        return objects, _load_labels(_text(row["labels"]), image_id)
    except (ValueError, TypeError):
        log.warning("catalogue index: the stored labels of image %s are not text", image_id)
        return objects, []


def _reindex_image(conn: sqlite3.Connection, image_id: str) -> bool:
    """Bring one image's ``collection_entries`` rows in line with its stored objects and labels;
    True when they changed. The caller owns the transaction. One odd stored row must not roll
    a write back or keep the server from starting, so what cannot be read counts as absent."""
    objects, labels = _objects_and_labels(conn, image_id)
    labelled = entries_for(objects, labels)
    wanted: dict[tuple[str, str], bool] = {e: e in labelled for e in entries_in_frame(objects)}
    if wanted == _stored_entries(conn, image_id):
        return False
    conn.execute("DELETE FROM collection_entries WHERE image_id = ?", (image_id,))
    conn.executemany(
        "INSERT INTO collection_entries (image_id, collection, designation, labelled)"
        " VALUES (?, ?, ?, ?)",
        [(image_id, c, d, int(on)) for (c, d), on in sorted(wanted.items())],
    )
    return True


def _reindex_all(conn: sqlite3.Connection) -> int:
    """`_reindex_image` for every image; how many changed. The caller owns the transaction."""
    ids = [r["id"] for r in conn.execute("SELECT id FROM images").fetchall()]
    return sum(_reindex_image(conn, image_id) for image_id in ids)


def _migrate_9_fill_entries(conn: sqlite3.Connection) -> None:
    _reindex_all(conn)


def _migrate_10_in_frame(conn: sqlite3.Connection) -> None:
    """Add ``labelled`` and the in-frame rows (#307). A database that came through step 9 in
    this same run already has the column: step 9 creates the table as it is now."""
    columns = {r["name"] for r in conn.execute("PRAGMA table_info(collection_entries)")}
    if "labelled" not in columns:
        conn.execute(
            "ALTER TABLE collection_entries ADD COLUMN labelled INTEGER NOT NULL DEFAULT 1"
        )
    _reindex_all(conn)


MIGRATIONS: dict[int, tuple[str | Callable[[sqlite3.Connection], None], ...]] = {
    2: ("ALTER TABLE images ADD COLUMN solve_hints_json TEXT",),
    3: ("ALTER TABLE images ADD COLUMN solve_failure TEXT",),
    4: ("ALTER TABLE images ADD COLUMN exported_version INTEGER",),
    # 5 replaces the exported document's version with its content hash (#91): an undo back to the
    # exported document is a new version but the same content, and should read as exported.
    5: (
        "ALTER TABLE images ADD COLUMN exported_hash TEXT",
        "ALTER TABLE images DROP COLUMN exported_version",
    ),
    # 6: which objects.json version an image's objects were looked up against (#17); NULL
    # means "never", and the startup backfill fills it in.
    6: ("ALTER TABLE images ADD COLUMN objects_catalog TEXT",),
    # 7: the content hash covers the objects' names (#217); current exports are re-stamped and
    # the catalogue stamps cleared, so the backfill revisits every image once.
    7: (_migrate_7_rehash_current_exports,),
    # 8: each object's kind is stored (#189), so the list filter and the editor's chips agree.
    8: (_migrate_8_classify_objects,),
    # 9: which catalogue entries each image has photographed (#302), derived from its objects
    # and labels and kept in step by every label write.
    9: (_COLLECTION_ENTRIES_TABLE, _COLLECTION_ENTRIES_INDEX, _migrate_9_fill_entries),
    # 10: entries that are in an image with their label off are stored too, unlabelled (#307).
    10: (_migrate_10_in_frame,),
    # 11: the AI overview's usage rows (#385).
    11: (_AI_USAGE_TABLE, _AI_USAGE_INDEX),
    # 12: the AI overviews and the label list each export drew (#385).
    12: (_migrate_12_exported_labels, _AI_OVERVIEWS_TABLE, _AI_OVERVIEWS_INDEX),
    # 13: the telescope and the site of each photo (#510), ids of the config's two lists.
    13: (_migrate_13_tags,),
    # 14: deleted photos whose files are still to go (#524), so a restart finishes the job.
    14: (_DELETED_FILES_TABLE,),
    # 15: the day each photo was taken, as its file says (#535).
    15: (_migrate_15_taken_on,),
}

SCHEMA = """
CREATE TABLE IF NOT EXISTS images (
    id                 TEXT PRIMARY KEY,
    created_at         TEXT NOT NULL,
    updated_at         TEXT NOT NULL,
    title              TEXT NOT NULL,
    original_name      TEXT NOT NULL,
    original_path      TEXT NOT NULL,
    preview_path       TEXT NOT NULL,
    thumb_path         TEXT NOT NULL,
    width              INTEGER NOT NULL,
    height             INTEGER NOT NULL,
    solve_status       TEXT NOT NULL DEFAULT 'pending',
    solve_error        TEXT,
    solve_failure      TEXT,
    solve_scale        REAL NOT NULL DEFAULT 1.0,
    nova_submission_id INTEGER,
    nova_job_id        INTEGER,
    wcs_text           TEXT,
    calibration_json   TEXT,
    solve_hints_json   TEXT,
    published          INTEGER NOT NULL DEFAULT 0,
    exported_at        TEXT,
    exported_hash      TEXT,
    objects_catalog    TEXT,
    exported_labels_json TEXT,
    equipment_id       TEXT,
    site_id            TEXT,
    taken_on           TEXT
);
CREATE INDEX IF NOT EXISTS images_created_at ON images (created_at);

CREATE TABLE IF NOT EXISTS objects (
    image_id      TEXT NOT NULL REFERENCES images (id) ON DELETE CASCADE,
    id            INTEGER NOT NULL,
    catalog_names TEXT NOT NULL,
    type          TEXT NOT NULL,
    x             REAL NOT NULL,
    y             REAL NOT NULL,
    radius        REAL NOT NULL DEFAULT 0,
    kind          TEXT NOT NULL DEFAULT 'other',
    PRIMARY KEY (image_id, id)
);

CREATE TABLE IF NOT EXISTS annotations (
    image_id    TEXT PRIMARY KEY REFERENCES images (id) ON DELETE CASCADE,
    style_json  TEXT NOT NULL,
    labels_json TEXT NOT NULL,
    version     INTEGER NOT NULL DEFAULT 1,
    updated_at  TEXT NOT NULL
);
"""
SCHEMA += f"\n{_AI_USAGE_TABLE};\n{_AI_USAGE_INDEX};\n"
SCHEMA += f"\n{_AI_OVERVIEWS_TABLE};\n{_AI_OVERVIEWS_INDEX};\n"
SCHEMA += f"\n{_DELETED_FILES_TABLE};\n"
SCHEMA += f"\n{_COLLECTION_ENTRIES_TABLE};\n{_COLLECTION_ENTRIES_INDEX};\n"

# ImageRecord fields stored as JSON text under a different column name. Every other field
# maps to a column of the same name; enums bind as their string and bools as 0/1.
JSON_COLUMNS: dict[str, tuple[str, type[BaseModel]]] = {
    "calibration": ("calibration_json", Calibration),
    "solve_hints": ("solve_hints_json", SolveHints),
}
IMAGE_COLUMNS: tuple[str, ...] = tuple(
    JSON_COLUMNS[name][0] if name in JSON_COLUMNS else name for name in ImageRecord.model_fields
)
# Every column but the WCS header, which can run to kilobytes a row and which the sitemap and
# the head tags never read (#226). The rows come back as ImageRecords with ``wcs_text`` None.
_LIGHT_COLUMNS = ", ".join(c for c in IMAGE_COLUMNS if c != "wcs_text")


def _parse_json_column[T: BaseModel](row: sqlite3.Row, column: str, model: type[T]) -> T | None:
    """One corrupt JSON cell must not take the whole image list down."""
    raw = row[column]
    if not raw:
        return None
    try:
        return model.model_validate_json(raw)
    except ValueError as exc:
        log.warning("image %s: ignoring unreadable %s: %s", row["id"], column, exc)
        return None


_OVERVIEW_STATES = frozenset(get_args(OverviewJobState))


def _overview(row: sqlite3.Row) -> OverviewRow | None:
    """An ``ai_overviews`` row, or None for one in a state this build does not know (a
    database a newer version wrote to): read as no overview at all, where it used to fail
    the whole page of cards it was on (#392)."""
    if row["state"] not in _OVERVIEW_STATES:
        log.warning(
            "AI overview of %s is in a state this version does not know; reading it as none",
            row["image_id"],
        )
        return None
    return OverviewRow.model_validate(dict(row))


def _row_to_image(row: sqlite3.Row) -> ImageRecord:
    data: dict[str, object] = dict(row)
    for name, (column, model) in JSON_COLUMNS.items():
        data[name] = _parse_json_column(row, column, model)
    return ImageRecord.model_validate(data)


def _encode(fields: Mapping[str, object]) -> dict[str, object]:
    """Record fields → column values."""
    values: dict[str, object] = {}
    for key, value in fields.items():
        if key in JSON_COLUMNS:
            values[JSON_COLUMNS[key][0]] = (
                value.model_dump_json() if isinstance(value, BaseModel) else None
            )
        else:
            values[key] = value
    return values


def _parse_column(raw_json: str) -> object:
    """A stored JSON column, or ``None`` when it is not JSON at all (a hand edit), so the
    tolerant loaders treat it like any other column of the wrong shape."""
    try:
        return json.loads(raw_json)
    except (ValueError, RecursionError):  # not JSON, over the int-digit limit, nested too deep
        return None


def _load_style(raw_json: str, image_id: str) -> StyleConfig:
    """Tolerant load of a stored style: a row written before hex validation existed (an early
    ``config.json`` could carry ``"text_color": "white"``) must not 500 every GET/export/
    re-solve for that image. Drop only the fields that fail and let the model's defaults fill
    them back in; a column that is not an object at all is all defaults. Never log the value,
    only the field name."""
    raw = _parse_column(raw_json)
    if not isinstance(raw, dict):
        log.warning("image %s: stored style is not a JSON object; using the defaults", image_id)
        return StyleConfig()
    try:
        style, dropped = validate_dropping_bad_fields(StyleConfig, raw)
    except ValidationError:  # nothing left to drop (a model-level error): all defaults
        log.warning("image %s: stored style is unreadable; using the defaults", image_id)
        return StyleConfig()
    if dropped:
        log.warning("image %s: dropping unreadable style fields %s", image_id, sorted(dropped))
    return style


def _load_labels(raw_json: str, image_id: str) -> list[Label]:
    """Tolerant load of the stored labels, with the policy of ``_load_style`` per label (#69):
    a field that no longer validates falls back to its default, so no object loses its label.
    A label whose position is unreadable or absent (this build always writes ``x`` and ``y``)
    is disabled and unpinned rather than shown at the top-left corner, so Reset positions can
    place it when the owner turns it back on. Only an entry that is not an object or has no
    readable ``object_id`` is dropped: there is nothing to attach it to. Logged by object id
    and field name, never by value."""
    raw = _parse_column(raw_json)
    if not isinstance(raw, list):
        log.warning("image %s: stored labels are not a JSON list; using none", image_id)
        return []
    labels: list[Label] = []
    repaired: list[tuple[int, list[str]]] = []
    unreadable = 0
    for entry in raw:
        if not isinstance(entry, dict):
            unreadable += 1
            continue
        try:
            label, dropped = validate_dropping_bad_fields(Label, entry)
        except ValidationError:
            unreadable += 1
            continue
        if dropped:
            repaired.append((label.object_id, sorted(dropped)))
        if not {"x", "y"} <= entry.keys() - dropped.keys():
            label = label.model_copy(update={"enabled": False, "pinned": False})
        labels.append(label)
    if repaired:
        log.warning("image %s: dropping unreadable label fields %s", image_id, repaired)
    if unreadable:
        log.warning("image %s: dropping %d unreadable label entries", image_id, unreadable)
    return labels


def _image_update(
    image_id: str, fields: Mapping[str, object], stamp: bool = True
) -> tuple[str, dict[str, object]]:
    """The ``UPDATE images`` statement and its parameters for ``fields`` plus a fresh
    ``updated_at`` (unless ``stamp`` is off: a rename while a solve runs leaves the solve's
    clock alone, #231); unknown columns are refused before anything is sent to SQLite."""
    values = _encode(fields)
    unknown = set(values) - set(IMAGE_COLUMNS)
    if unknown:
        raise ValueError(f"unknown image columns: {sorted(unknown)}")
    if stamp:
        values["updated_at"] = utcnow_iso()
    assignments = ", ".join(f"{k} = :{k}" for k in values)
    values["id"] = image_id
    return f"UPDATE images SET {assignments} WHERE id = :id", values


def _annotation_row(ann: Annotations) -> tuple[str, str]:
    """``(style_json, labels_json)`` for the ``annotations`` table's write path, shared by
    ``save_annotations`` and ``update_annotations_if_version``."""
    return ann.style.model_dump_json(), json.dumps([lab.model_dump() for lab in ann.labels])


def names_text(objects: Iterable[SolveObject]) -> str:
    """The objects' names as the ``objects`` table stores them, one object per line in id order:
    the third input of ``content_hash``."""
    return "\n".join(json.dumps(o.catalog_names) for o in sorted(objects, key=lambda o: o.id))


def _names_text(conn: sqlite3.Connection, image_id: str) -> str:
    rows = conn.execute(
        "SELECT catalog_names FROM objects WHERE image_id = ? ORDER BY id", (image_id,)
    ).fetchall()
    return "\n".join(r["catalog_names"] for r in rows)


def hash_of(ann: Annotations, objects: Iterable[SolveObject]) -> str:
    """``content_hash`` of ``ann`` over ``objects`` as the write path would store them (the PUT
    response carries it without a second read)."""
    return content_hash(*_annotation_row(ann), names_text(objects))


def content_hash(style_json: str, labels_json: str, names: str) -> str:
    """The rendered document's identity by content, over the text the rows store (the write
    paths dump the models deterministically, so equal documents hash alike): the style, the
    labels and the objects' names, which the label text is built from (#217).
    ``Annotations.content_hash`` and ``images.exported_hash`` are this; the pages compare them
    (#91)."""
    return hashlib.sha256(f"{style_json}\n{labels_json}\n{names}".encode()).hexdigest()[:32]


def _row_to_object(row: sqlite3.Row) -> SolveObject:
    return SolveObject(
        id=row["id"],
        catalog_names=json.loads(row["catalog_names"]),
        type=row["type"],
        x=row["x"],
        y=row["y"],
        radius=row["radius"],
        kind=row["kind"],
    )


#: The objects table's insert, shared by the solve's write and ``replace_objects``.
_INSERT_OBJECT = (
    "INSERT INTO objects (image_id, id, catalog_names, type, x, y, radius, kind)"
    " VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
)


def _object_rows(image_id: str, objects: Iterable[SolveObject]) -> list[tuple[object, ...]]:
    """One parameter tuple per object for ``_INSERT_OBJECT``; the kind is classified here, at
    the only place a row is written, whatever the caller's ``kind`` says."""
    return [
        (image_id, o.id, json.dumps(o.catalog_names), o.type, o.x, o.y, o.radius, kind_of(o))
        for o in objects
    ]


@contextmanager
def _transaction(conn: sqlite3.Connection, immediate: bool = False) -> Iterator[None]:
    """One explicit transaction on an autocommit connection: committed on a clean exit (a
    ``return`` inside the block included), rolled back when anything is raised. ``immediate``
    takes the write lock at once, for a block that reads before it writes."""
    conn.execute("BEGIN IMMEDIATE" if immediate else "BEGIN")
    try:
        yield
    except BaseException:
        # SQLite has already rolled back after a full disk or an I/O error; a second ROLLBACK
        # would raise and hide the real cause.
        if conn.in_transaction:
            conn.execute("ROLLBACK")
        raise
    conn.execute("COMMIT")


class Database:
    def __init__(self, path: Path) -> None:
        self.path = path

    # -- connection management -------------------------------------------------

    @contextmanager
    def connect(self) -> Iterator[sqlite3.Connection]:
        conn = sqlite3.connect(self.path, timeout=30, isolation_level=None)
        try:
            conn.row_factory = sqlite3.Row
            # The search's normaliser runs in Python so a Cyrillic title case-folds too and
            # a space in "M 27" never matters; `instr` rather than LIKE, so a "%" in the
            # query is a "%".
            conn.create_function("fold", 1, fold, deterministic=True)
            conn.create_function("fold_names", 1, fold_names, deterministic=True)
            conn.execute("PRAGMA foreign_keys = ON")
            yield conn
        finally:
            conn.close()

    def init(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with self.connect() as conn:
            conn.execute("PRAGMA journal_mode = WAL")
            version = int(conn.execute("PRAGMA user_version").fetchone()[0])
            if version > SCHEMA_VERSION:
                raise RuntimeError(
                    f"database schema {version} is newer than this build ({SCHEMA_VERSION});"
                    " upgrade AstroCaption or restore a matching data directory"
                )
            if version < 1:
                conn.executescript(SCHEMA)
                conn.execute(f"PRAGMA user_version = {SCHEMA_VERSION}")
                return
            for target in range(version + 1, SCHEMA_VERSION + 1):
                # SQLite DDL is transactional: a failed step leaves the old version stamped.
                conn.execute("BEGIN")
                try:
                    for step in MIGRATIONS[target]:
                        if callable(step):
                            step(conn)
                        else:
                            conn.execute(step)
                    conn.execute(f"PRAGMA user_version = {target}")
                    conn.execute("COMMIT")
                except Exception:
                    conn.execute("ROLLBACK")
                    raise

    # -- images -----------------------------------------------------------------

    def insert_image(self, rec: ImageRecord) -> None:
        fields = {
            **rec.model_dump(exclude=set(JSON_COLUMNS)),
            **{name: getattr(rec, name) for name in JSON_COLUMNS},
        }
        values = _encode(fields)
        cols = ", ".join(IMAGE_COLUMNS)
        params = ", ".join(f":{c}" for c in IMAGE_COLUMNS)
        with self.connect() as conn:
            conn.execute(f"INSERT INTO images ({cols}) VALUES ({params})", values)

    def images_without_taken_on(self) -> list[tuple[str, str]]:
        """``(id, original_path)`` of every image whose file has not been read for the day it
        was taken (#535), oldest first."""
        with self.connect() as conn:
            rows = conn.execute(
                "SELECT id, original_path FROM images WHERE taken_on IS NULL ORDER BY rowid"
            ).fetchall()
        return [(str(r["id"]), str(r["original_path"])) for r in rows]

    def set_taken_on(self, image_id: str, taken_on: str) -> None:
        """Store what the start-up pass read from one image's file (#535): a day, or ``""``
        for none. Only while the row is still unread, and never ``updated_at``: nothing the
        owner made has changed."""
        with self.connect() as conn:
            conn.execute(
                "UPDATE images SET taken_on = ? WHERE id = ? AND taken_on IS NULL",
                (taken_on, image_id),
            )

    def labelled_entries_of(self, image_ids: Collection[str]) -> dict[str, list[str]]:
        """The catalogue entries labelled on each of `image_ids` (#535), as the list's
        ``entry`` filter takes one (``messier:M 42``): in the catalogues' own order, each by
        number. One read for a page of the gallery; an image with none has no key."""
        ids = list(image_ids)
        if not ids:
            return {}
        marks = ", ".join("?" for _ in ids)
        with self.connect() as conn:
            rows = conn.execute(
                "SELECT image_id, collection, designation FROM collection_entries"
                f" WHERE labelled = 1 AND image_id IN ({marks})",
                ids,
            ).fetchall()
        found: dict[str, list[tuple[int, int, str, str]]] = {}
        for r in rows:
            collection, designation = str(r["collection"]), str(r["designation"])
            if collection not in _COLLECTION_RANK:
                continue  # a catalogue this build no longer ships
            # The last run of digits: the 155 of "Sh2-155", not the 2 of its "Sh2".
            numbers = re.findall(r"\d+", designation)
            found.setdefault(str(r["image_id"]), []).append(
                (
                    _COLLECTION_RANK[collection],
                    int(numbers[-1]) if numbers else 0,
                    designation,
                    f"{collection}:{designation}",
                )
            )
        return {image_id: [e[3] for e in sorted(entries)] for image_id, entries in found.items()}

    def image_ids(self) -> list[str]:
        """Every image's id, published or not, oldest first: what a photo's short address is
        worked out against (#449)."""
        with self.connect() as conn:
            rows = conn.execute("SELECT id FROM images ORDER BY rowid").fetchall()
        return [str(row["id"]) for row in rows]

    def get_image(self, image_id: str) -> ImageRecord | None:
        with self.connect() as conn:
            row = conn.execute("SELECT * FROM images WHERE id = ?", (image_id,)).fetchone()
        return _row_to_image(row) if row else None

    def _list_images(
        self,
        limit: int,
        before: str | None,
        conds: list[str],
        values: list[object],
        narrow: tuple[list[str], list[object]] = ([], []),
    ) -> ImagePage:
        # "Newest first" is insertion order: rowid, not created_at. created_at is a wall-clock
        # stamp with whole-second resolution, so rows a moment apart tie there, and a host whose
        # clock is stepped backwards (WSL2 does it every half minute) stamps a later upload with
        # an earlier time (#214). rowid never does either: without AUTOINCREMENT SQLite reuses a
        # deleted newest row's rowid, but that is still the highest. Paging is keyset on the same
        # order (SPEC § 8): the page after `before` is everything inserted before that row, so an
        # upload or a delete elsewhere never shifts it. One row more than asked tells whether a
        # page follows.
        with self.connect() as conn:
            if before is not None:
                # The cursor must be a row of this list, not merely a row: a visitor's `before`
                # naming an unpublished image would otherwise page on (200) while an unknown id is
                # 410, and the difference would tell them which private ids exist (#227).
                where = " AND ".join(["id = ?", *conds])
                cursor = conn.execute(
                    f"SELECT rowid FROM images WHERE {where}", (before, *values)
                ).fetchone()
                if cursor is None:
                    raise UnknownCursor(before)
                conds.append("rowid < ?")
                values.append(cursor[0])
            # After the cursor check, not in it (`_ids_condition`).
            conds = [*conds, *narrow[0]]
            values = [*values, *narrow[1]]
            clause = f" WHERE {' AND '.join(conds)}" if conds else ""
            rows = conn.execute(
                f"SELECT * FROM images{clause} ORDER BY rowid DESC LIMIT ?",
                (*values, limit + 1),
            ).fetchall()
        items = [_row_to_image(r) for r in rows[:limit]]
        return ImagePage(items, items[-1].id if len(rows) > limit else None)

    def list_images(
        self, limit: int = PAGE_LIMIT, before: str | None = None, filter: ListFilter = NO_FILTER
    ) -> ImagePage:
        conds, values = _filter_conditions(filter)
        return self._list_images(limit, before, conds, values, _ids_condition(filter))

    def list_published_images(
        self, limit: int = PAGE_LIMIT, before: str | None = None, filter: ListFilter = NO_FILTER
    ) -> ImagePage:
        """The gallery's rows: published and currently solved, newest first (SPEC § 5.5), then
        whatever `filter` narrows further. Which filters are public is the gallery endpoint's
        business (it declares only the public ones); here an owner field can only narrow."""
        conds, values = _filter_conditions(filter)
        return self._list_images(
            limit, before, [*_GALLERY_CONDS, *conds], [*_GALLERY_VALUES, *values]
        )

    def published_neighbours(
        self, image_id: str, filter: ListFilter = NO_FILTER, reach: int = 5
    ) -> Neighbourhood | None:
        """The gallery rows either side of ``image_id`` in the list ``filter`` gives, in that
        list's order (rowid, as ``_list_images`` explains), or None when the image is not a
        row of that list. Several each way and not one: the caller passes over a row whose
        export files are gone, as the list does. Without the WCS header."""
        conds, values = _filter_conditions(filter)
        where = " AND ".join([*_GALLERY_CONDS, *conds])
        params = [*_GALLERY_VALUES, *values]
        with self.connect() as conn:
            here = conn.execute(
                f"SELECT rowid FROM images WHERE id = ? AND {where}", (image_id, *params)
            ).fetchone()
            if here is None:
                return None
            newer = conn.execute(
                f"SELECT {_LIGHT_COLUMNS} FROM images WHERE {where} AND rowid > ?"
                " ORDER BY rowid ASC LIMIT ?",
                (*params, here[0], reach),
            ).fetchall()
            older = conn.execute(
                f"SELECT {_LIGHT_COLUMNS} FROM images WHERE {where} AND rowid < ?"
                " ORDER BY rowid DESC LIMIT ?",
                (*params, here[0], reach),
            ).fetchall()
            position, total = conn.execute(
                f"SELECT COALESCE(SUM(rowid >= ?), 0), COUNT(*) FROM images WHERE {where}",
                (here[0], *params),
            ).fetchone()
        return Neighbourhood(
            [_row_to_image(r) for r in newer], [_row_to_image(r) for r in older], position, total
        )

    def published_images(self, limit: int | None = None) -> list[ImageRecord]:
        """The gallery's rows newest first, all of them or the newest ``limit``: the sitemap
        and the head tags (#187). Without the WCS header (#226)."""
        sql = f"SELECT {_LIGHT_COLUMNS} FROM images WHERE {_GALLERY_WHERE} ORDER BY rowid DESC"
        params: list[object] = [*_GALLERY_VALUES]
        if limit is not None:
            sql += " LIMIT ?"
            params.append(limit)
        with self.connect() as conn:
            rows = conn.execute(sql, params).fetchall()
        return [_row_to_image(r) for r in rows]

    def tag_counts(self) -> tuple[dict[str, int], dict[str, int]]:
        """How many photos carry each telescope id and each site id (#510); photos with none
        are left out."""
        counts: list[dict[str, int]] = []
        with self.connect() as conn:
            for column in ("equipment_id", "site_id"):
                rows = conn.execute(
                    f"SELECT {column} AS tag, count(*) AS n FROM images"
                    f" WHERE {column} IS NOT NULL GROUP BY {column}"
                ).fetchall()
                counts.append({str(r["tag"]): int(r["n"]) for r in rows})
        return counts[0], counts[1]

    def drop_unknown_tags(
        self, equipment_ids: Collection[str] | None, site_ids: Collection[str] | None
    ) -> int:
        """Take off every photo a telescope or a site that is not one of these (#510): the
        entry was removed from the config, and a new one that is later given the same id
        must not inherit the photos. None leaves that column alone; an empty collection
        clears it everywhere. No ``updated_at`` stamp: nothing about the photo itself
        changed, and a running solve's clock is left alone. Returns the rows changed."""
        changed = 0
        with self.connect() as conn, _transaction(conn, immediate=True):
            for column, known in (("equipment_id", equipment_ids), ("site_id", site_ids)):
                if known is None:
                    continue
                ids = sorted(known)
                unknown = f" AND {column} NOT IN ({_marks(ids)})" if ids else ""
                changed += conn.execute(
                    f"UPDATE images SET {column} = NULL WHERE {column} IS NOT NULL{unknown}",
                    ids,
                ).rowcount
        return changed

    def tag_matching(
        self,
        filter: ListFilter,
        changes: Mapping[str, str | None],
        *,
        trim: bool,
        names: tuple[Mapping[str, str], Mapping[str, str]],
        dry_run: bool,
        expect: BulkTags | None = None,
    ) -> BulkTags:
        """Set the telescope, the site or both of every photo ``filter`` gives (#510), and with
        ``trim`` take a hand-typed copy of their names off the end of its title.

        ``changes`` holds only the columns to set (``equipment_id``, ``site_id``); a column
        left out keeps each photo's own value. ``names`` are the config's telescope and site
        names by id: a stored id it does not hold counts as none when the title is judged.
        Like a rename, a row is written only when something about it changes, and without
        the ``updated_at`` stamp while its solve is queued or running. All rows or none: one
        transaction. A dry run counts and writes nothing. With ``expect`` (what a dry
        run gave), a write whose own numbers or photos differ raises `CountsMoved` and writes
        nothing (`_moved`)."""
        unknown = set(changes) - {"equipment_id", "site_id"}
        if unknown:
            raise ValueError(f"not tag columns: {sorted(unknown)}")
        conds, values = _filter_conditions(filter)
        id_conds, id_values = _ids_condition(filter)
        where = " AND ".join([*conds, *id_conds]) or "1"
        select = (
            "SELECT id, title, equipment_id, site_id, solve_status FROM images"
            f" WHERE {where} ORDER BY rowid"
        )
        known = dict(zip(("equipment_id", "site_id"), names, strict=True))
        telescopes, sites = names
        matched = changed = shortened = 0
        writes: list[tuple[str, dict[str, object], bool]] = []
        marks: list[str] = []
        # The write lock first, for a write: the rows are read and written as one moment.
        with self.connect() as conn, _transaction(conn, immediate=not dry_run):
            for row in conn.execute(select, [*values, *id_values]).fetchall():
                matched += 1
                after: dict[str, str | None] = {}
                for column in ("equipment_id", "site_id"):
                    has = row[column]
                    wanted = changes.get(column, has)
                    # "None" for a photo whose stored id the config has lost: it reads as
                    # none already, and the id is what restoring the entry would bring back.
                    lost = has is not None and has not in known[column]
                    after[column] = has if (wanted is None and lost) else wanted
                fields: dict[str, object] = {
                    column: value for column, value in after.items() if value != row[column]
                }
                if fields:
                    changed += 1
                if trim:
                    title = trimmed(
                        row["title"],
                        telescopes.get(after["equipment_id"] or ""),
                        sites.get(after["site_id"] or ""),
                    )
                    if title != row["title"]:
                        fields["title"] = title
                        shortened += 1
                marks.append(f"{row['id']} {json.dumps(fields, sort_keys=True)}")
                if fields:
                    writes.append((row["id"], fields, row["solve_status"] not in _BUSY_STATUSES))
            found = BulkTags(matched=matched, changed=changed, trimmed=shortened, seen=_seen(marks))
            if not dry_run:
                if _moved(expect, found):
                    raise CountsMoved  # rolls back; nothing was written yet
                for image_id, fields, stamp in writes:
                    sql, params = _image_update(image_id, fields, stamp=stamp)
                    conn.execute(sql, params)
        return found

    def delete_many(
        self, ids: Collection[str], *, dry_run: bool, expect: BulkDeleted | None = None
    ) -> BulkDeleted:
        """Delete the photos ``ids`` names (#513): by id and by nothing else, so no filter
        can widen what goes. An id that does not exist is left out. The rows are read and
        deleted as one moment, all or none, and a write whose numbers differ from ``expect``
        raises `CountsMoved` before any row goes. ``deleted_ids`` are the rows deleted, for
        the caller to remove their files."""
        chosen = sorted(set(ids))
        marks = ", ".join("?" * len(chosen))
        with self.connect() as conn, _transaction(conn, immediate=not dry_run):
            rows = (
                conn.execute(
                    f"SELECT id, published FROM images WHERE id IN ({marks}) ORDER BY rowid",
                    chosen,
                ).fetchall()
                if chosen
                else []
            )
            found = BulkDeleted(
                matched=len(rows),
                published=sum(1 for r in rows if r["published"]),
                seen=_seen(f"{r['id']} {int(r['published'])}" for r in rows),
            )
            if dry_run:
                return found
            if _moved(expect, found):
                raise CountsMoved  # rolls back; nothing was deleted yet
            present = [r["id"] for r in rows]
            if present:
                conn.execute(
                    f"DELETE FROM images WHERE id IN ({', '.join('?' * len(present))})", present
                )
                conn.executemany(_FILES_TO_GO, [(image_id,) for image_id in present])
        return replace(found, deleted_ids=tuple(present))

    def publish_matching(
        self,
        filter: ListFilter,
        published: bool,
        *,
        why_not: Callable[[ImageRecord], Literal["unsolved", "unexported"] | None],
        dry_run: bool,
        expect: BulkPublished | None = None,
    ) -> BulkPublished:
        """Publish or unpublish every photo ``filter`` gives (#513). A photo already in the
        wanted state is counted as such and left alone; one to publish that ``why_not`` names
        a reason for (not solved, no export) is counted under that reason and left alone.
        The rows are read and written as one moment, and a write whose numbers differ from
        ``expect`` raises `CountsMoved` before any row changes. Stamped like the single
        publish. ``changed_ids`` are the photos written, for the caller's follow-up work."""
        conds, values = _filter_conditions(filter)
        id_conds, id_values = _ids_condition(filter)
        where = " AND ".join([*conds, *id_conds]) or "1"
        select = f"SELECT {_LIGHT_COLUMNS} FROM images WHERE {where} ORDER BY rowid"
        counts = {"unsolved": 0, "unexported": 0, "already": 0}
        matched = 0
        change: list[str] = []
        marks: list[str] = []
        with self.connect() as conn, _transaction(conn, immediate=not dry_run):
            for row in conn.execute(select, [*values, *id_values]).fetchall():
                rec = _row_to_image(row)
                matched += 1
                if rec.published == published:
                    counts["already"] += 1
                    marks.append(f"{rec.id} already")
                    continue
                reason = why_not(rec) if published else None
                if reason is not None:
                    counts[reason] += 1
                    marks.append(f"{rec.id} {reason}")
                    continue
                change.append(rec.id)
                marks.append(f"{rec.id} change")
            found = BulkPublished(
                matched=matched,
                changed=len(change),
                unsolved=counts["unsolved"],
                unexported=counts["unexported"],
                already=counts["already"],
                seen=_seen(marks),
            )
            if not dry_run:
                if _moved(expect, found):
                    raise CountsMoved  # rolls back; nothing was written yet
                for image_id in change:
                    sql, params = _image_update(image_id, {"published": published}, stamp=True)
                    conn.execute(sql, params)
        return replace(found, changed_ids=tuple(change))

    def count_published_images(self) -> int:
        """How many gallery rows there are (files on disk not checked): the gallery page's
        description (#187)."""
        with self.connect() as conn:
            row = conn.execute(
                f"SELECT COUNT(*) FROM images WHERE {_GALLERY_WHERE}", _GALLERY_VALUES
            ).fetchone()
        return int(row[0])

    def images_needing_solve(self) -> list[ImageRecord]:
        with self.connect() as conn:
            rows = conn.execute(
                "SELECT * FROM images WHERE solve_status IN (?, ?) ORDER BY created_at",
                _BUSY_STATUSES,
            ).fetchall()
        return [_row_to_image(r) for r in rows]

    def images_for_catalog_backfill(self, version: str) -> list[ImageRecord]:
        """Solved images with a stored WCS whose objects were last looked up against another
        catalogue version (or never), oldest first."""
        with self.connect() as conn:
            rows = conn.execute(
                "SELECT * FROM images WHERE solve_status = ? AND wcs_text IS NOT NULL"
                " AND (objects_catalog IS NULL OR objects_catalog != ?)"
                " ORDER BY created_at, rowid",
                (SolveStatus.SOLVED.value, version),
            ).fetchall()
        return [_row_to_image(r) for r in rows]

    def update_image(self, image_id: str, fields: Mapping[str, object], stamp: bool = True) -> None:
        """Update the given record fields; ``updated_at`` is refreshed unless ``stamp`` is off
        (see ``_image_update``)."""
        sql, values = _image_update(image_id, fields, stamp)
        with self.connect() as conn:
            cur = conn.execute(sql, values)
        if cur.rowcount == 0:
            # Allowed: the worker writes to rows a delete may have removed meanwhile. Said here
            # rather than passed over in silence (#80).
            log.debug("update_image: no row with id %s (fields %s)", image_id, sorted(values))

    def store_solve_result(
        self,
        image_id: str,
        objects: list[SolveObject],
        ann: Annotations,
        fields: Mapping[str, object],
    ) -> bool:
        """A finished solve, in one transaction (#174): the objects replaced, the layout
        upserted and the row updated (``fields`` plus ``updated_at``), so a reader of
        ``/objects`` and ``/annotations`` sees either the previous solve or this one, never the
        new objects with the old labels. False, with nothing written, when the image row is
        gone: a delete landed during the solve, and its objects and layout must not come back.
        """
        sql, values = _image_update(image_id, fields)
        style_json, labels_json = _annotation_row(ann)
        with self.connect() as conn, _transaction(conn):
            cur = conn.execute(sql, values)
            if cur.rowcount == 0:
                log.debug("store_solve_result: no row with id %s; nothing stored", image_id)
                return False
            conn.execute("DELETE FROM objects WHERE image_id = ?", (image_id,))
            conn.executemany(_INSERT_OBJECT, _object_rows(image_id, objects))
            conn.execute(
                "INSERT INTO annotations (image_id, style_json, labels_json, version,"
                " updated_at) VALUES (?, ?, ?, ?, ?)"
                " ON CONFLICT (image_id) DO UPDATE SET style_json = excluded.style_json,"
                " labels_json = excluded.labels_json, version = excluded.version,"
                " updated_at = excluded.updated_at",
                (image_id, style_json, labels_json, ann.version, ann.updated_at),
            )
            _reindex_image(conn, image_id)
        return True

    def delete_image(self, image_id: str) -> bool:
        """Delete the photo's row, and note in the same transaction that its files are
        still to go (`files_removed` takes the note away)."""
        with self.connect() as conn, _transaction(conn, immediate=True):
            cur = conn.execute("DELETE FROM images WHERE id = ?", (image_id,))
            if cur.rowcount > 0:
                conn.execute(_FILES_TO_GO, (image_id,))
            return cur.rowcount > 0

    def files_to_remove(self) -> list[str]:
        """The deleted photos whose files were not seen to go (#524): the delete was cut
        short by a restart, or a file would not be removed."""
        with self.connect() as conn:
            # Never a photo that has a row: the note and the row's delete are one
            # transaction, so only a hand-edited database could hold both.
            rows = conn.execute(
                "SELECT image_id FROM deleted_files"
                " WHERE image_id NOT IN (SELECT id FROM images) ORDER BY rowid"
            ).fetchall()
        return [r["image_id"] for r in rows]

    def files_removed(self, ids: Collection[str]) -> None:
        """These deleted photos' folders are gone from the disk."""
        if not ids:
            return
        with self.connect() as conn:
            conn.executemany(
                "DELETE FROM deleted_files WHERE image_id = ?", [(image_id,) for image_id in ids]
            )

    # -- AI usage (#385) ---------------------------------------------------------

    def add_ai_usage(
        self,
        *,
        at: str,
        image_id: str | None,
        model: str,
        usage: Usage,
        cost_usd: float,
        estimated: bool = False,
        completed: bool = False,
    ) -> None:
        with self.connect() as conn:
            conn.execute(
                "INSERT INTO ai_usage (at, image_id, model, input_tokens, cache_write_tokens,"
                " cache_read_tokens, output_tokens, searches, cost_usd, estimated, completed)"
                " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    at,
                    image_id,
                    model,
                    usage.input_tokens,
                    usage.cache_write_tokens,
                    usage.cache_read_tokens,
                    usage.output_tokens,
                    usage.searches,
                    cost_usd,
                    int(estimated),
                    int(completed),
                ),
            )

    def ai_usage_between(self, start: str, end: str) -> tuple[float, int]:
        """What was spent, and how many overviews were finished, from ``start`` up to but not
        including ``end`` (both as ``at`` is stored)."""
        with self.connect() as conn:
            row = conn.execute(
                "SELECT COALESCE(SUM(cost_usd), 0.0), COALESCE(SUM(completed), 0)"
                " FROM ai_usage WHERE at >= ? AND at < ?",
                (start, end),
            ).fetchone()
        return float(row[0]), int(row[1])

    def dearest_ai_usage(self) -> float | None:
        """The cost of the dearest response that reported its usage in full; None when there
        is none. Estimates are left out, so one never raises the next."""
        with self.connect() as conn:
            row = conn.execute("SELECT MAX(cost_usd) FROM ai_usage WHERE estimated = 0").fetchone()
        return None if row[0] is None else float(row[0])

    # -- AI overviews (#385) -----------------------------------------------------
    #
    # Every change of state is one UPDATE that names the state it expects, so a route's hook
    # and the worker cannot both win; each returns whether a row changed.

    def _overview_change(self, sql: str, params: tuple[object, ...]) -> bool:
        with self.connect() as conn:
            return conn.execute(sql, params).rowcount > 0

    def get_overview(self, image_id: str) -> OverviewRow | None:
        with self.connect() as conn:
            row = conn.execute(
                "SELECT * FROM ai_overviews WHERE image_id = ?", (image_id,)
            ).fetchone()
        return _overview(row) if row else None

    def overview_is_foreign(self, image_id: str) -> bool:
        """Whether the image has an overview row in a state this build does not know (a
        database a newer version wrote to), which every reader takes for no overview."""
        with self.connect() as conn:
            row = conn.execute(
                "SELECT state FROM ai_overviews WHERE image_id = ?", (image_id,)
            ).fetchone()
        return row is not None and row["state"] not in _OVERVIEW_STATES

    def overviews_of(self, image_ids: Sequence[str]) -> dict[str, OverviewRow]:
        """The rows of these images without the text itself (a page of cards needs the
        states, not kilobytes of prose each)."""
        ids = list(image_ids)
        if not ids:
            return {}
        with self.connect() as conn:
            rows = conn.execute(
                f"SELECT {_OVERVIEW_LIGHT} FROM ai_overviews WHERE image_id IN ({_marks(ids)})",
                ids,
            ).fetchall()
        found = ((r["image_id"], _overview(r)) for r in rows)
        return {image_id: row for image_id, row in found if row is not None}

    def queue_overview(self, image_id: str, at: str) -> bool:
        """A new job for the image, its attempts and failure cleared; the text it has stays.
        False when one is already queued or being written, or the image is gone."""
        with self.connect() as conn:
            if not conn.execute("SELECT 1 FROM images WHERE id = ?", (image_id,)).fetchone():
                return False
            cur = conn.execute(
                "INSERT INTO ai_overviews (image_id, state, queued_at) VALUES (?, 'queued', ?)"
                " ON CONFLICT (image_id) DO UPDATE SET state = 'queued',"
                " queued_at = excluded.queued_at, attempts = 0, failure = NULL,"
                " not_before = NULL WHERE ai_overviews.state IN ('ready', 'failed')",
                (image_id, at),
            )
            return cur.rowcount > 0

    _DUE = (
        " FROM ai_overviews o JOIN images i ON i.id = o.image_id"
        " WHERE o.state = 'queued' AND i.published = 1"
    )

    def next_overview(self, now: str) -> str | None:
        """The oldest queued job of a published image whose retry, if it waits for one, is
        due."""
        with self.connect() as conn:
            row = conn.execute(
                "SELECT o.image_id" + self._DUE + " AND (o.not_before IS NULL OR"
                " o.not_before <= ?) ORDER BY o.queued_at, o.image_id LIMIT 1",
                (now,),
            ).fetchone()
        return row[0] if row else None

    def next_overview_time(self, now: str) -> str | None:
        """When the next waiting retry falls due; None when none waits."""
        with self.connect() as conn:
            row = conn.execute(
                "SELECT MIN(o.not_before)" + self._DUE + " AND o.not_before > ?", (now,)
            ).fetchone()
        return row[0] if row else None

    def start_overview(self, image_id: str, job_key: str | None) -> bool:
        return self._overview_change(
            "UPDATE ai_overviews SET state = 'writing', attempts = attempts + 1, job_key = ?,"
            " not_before = NULL WHERE image_id = ? AND state = 'queued'",
            (job_key, image_id),
        )

    def finish_overview(
        self,
        image_id: str,
        *,
        labels_key: str,
        markdown: str,
        blocks_json: str,
        sources_json: str,
        model: str,
        web_search: bool,
        written_at: str,
    ) -> bool:
        return self._overview_change(
            "UPDATE ai_overviews SET state = 'ready', attempts = 0, failure = NULL,"
            " labels_key = ?, markdown = ?, blocks_json = ?, sources_json = ?, model = ?,"
            " web_search = ?, written_at = ? WHERE image_id = ? AND state = 'writing'",
            (
                labels_key,
                markdown,
                blocks_json,
                sources_json,
                model,
                int(web_search),
                written_at,
                image_id,
            ),
        )

    def fail_overview(self, image_id: str, code: str) -> bool:
        return self._overview_change(
            "UPDATE ai_overviews SET state = 'failed', failure = ?, not_before = NULL"
            " WHERE image_id = ? AND state IN ('queued', 'writing')",
            (code, image_id),
        )

    def retry_overview(self, image_id: str, not_before: str | None) -> bool:
        """Back to the queue with its attempts kept, to be tried from ``not_before`` on."""
        return self._overview_change(
            "UPDATE ai_overviews SET state = 'queued', not_before = ?"
            " WHERE image_id = ? AND state = 'writing'",
            (not_before, image_id),
        )

    def release_overview(self, image_id: str) -> bool:
        """Back to the queue with the attempt given back: the run ended for a reason that is
        not the photo's (the account, a shutdown)."""
        return self._overview_change(
            "UPDATE ai_overviews SET state = 'queued', attempts = MAX(attempts - 1, 0)"
            " WHERE image_id = ? AND state = 'writing'",
            (image_id,),
        )

    def drop_overview_job(self, image_id: str) -> None:
        """There is nothing to write for the image: a text it has stays, an empty row goes."""
        with self.connect() as conn, _transaction(conn):
            conn.execute(
                "DELETE FROM ai_overviews WHERE image_id = ? AND written_at IS NULL", (image_id,)
            )
            conn.execute(
                "UPDATE ai_overviews SET state = 'ready', attempts = 0, failure = NULL,"
                " not_before = NULL WHERE image_id = ?",
                (image_id,),
            )

    def writing_overviews(self) -> list[OverviewRow]:
        with self.connect() as conn:
            rows = conn.execute(
                f"SELECT {_OVERVIEW_LIGHT} FROM ai_overviews WHERE state = 'writing'"
                " ORDER BY queued_at, image_id"
            ).fetchall()
        return [OverviewRow.model_validate(dict(r)) for r in rows]

    def images_missing_overview(self) -> list[ImageRecord]:
        """Published, solved, exported images that have no text and no job that could still
        give them one, oldest first."""
        with self.connect() as conn:
            rows = conn.execute(
                f"SELECT {', '.join('i.' + c for c in _LIGHT_COLUMNS.split(', '))}"
                " FROM images i LEFT JOIN ai_overviews o ON o.image_id = i.id"
                " WHERE i.published = 1 AND i.solve_status = ? AND i.exported_at IS NOT NULL"
                " AND (o.image_id IS NULL OR (o.written_at IS NULL AND o.state = 'failed'))"
                " ORDER BY i.created_at, i.rowid",
                (SolveStatus.SOLVED.value,),
            ).fetchall()
        return [_row_to_image(r) for r in rows]

    # -- objects ----------------------------------------------------------------

    def replace_objects(self, image_id: str, objects: list[SolveObject]) -> None:
        with self.connect() as conn, _transaction(conn):
            conn.execute("DELETE FROM objects WHERE image_id = ?", (image_id,))
            conn.executemany(_INSERT_OBJECT, _object_rows(image_id, objects))
            _reindex_image(conn, image_id)

    def reclassify_objects(self) -> int:
        """Bring every stored ``kind`` in line with what `classify` says today and return how
        many rows moved. Run at every start: a release that ships a new names table changes the
        answer for some objects, and the editor's chips and the list filter read the column, so
        nothing else would notice until a re-solve."""
        with self.connect() as conn, _transaction(conn):
            return _reclassify(conn)

    def get_objects(self, image_id: str) -> list[SolveObject]:
        with self.connect() as conn:
            rows = conn.execute(
                "SELECT * FROM objects WHERE image_id = ? ORDER BY id", (image_id,)
            ).fetchall()
        return [_row_to_object(r) for r in rows]

    def count_objects(self, image_id: str) -> int:
        with self.connect() as conn:
            row = conn.execute(
                "SELECT COUNT(*) FROM objects WHERE image_id = ?", (image_id,)
            ).fetchone()
        return int(row[0])

    def page_decorations(self, image_ids: list[str]) -> dict[str, PageDecoration]:
        """Object count and annotations hash for ``image_ids``, one page of the list (#226), in
        one connection and one pass over the objects; images with neither are absent. The old
        pair of helpers scanned the whole library for every page."""
        if not image_ids:
            return {}
        marks, params = _marks(image_ids), tuple(image_ids)
        with self.connect() as conn:
            annotations = {
                r["image_id"]: (r["style_json"], r["labels_json"])
                for r in conn.execute(
                    "SELECT image_id, style_json, labels_json FROM annotations"
                    f" WHERE image_id IN ({marks})",
                    params,
                )
            }
            names: dict[str, list[str]] = {}
            for r in conn.execute(
                f"SELECT image_id, catalog_names FROM objects WHERE image_id IN ({marks}) ORDER BY id",
                params,
            ):
                names.setdefault(r["image_id"], []).append(r["catalog_names"])
        out: dict[str, PageDecoration] = {}
        for image_id in set(annotations) | set(names):
            stored = annotations.get(image_id)
            digest = (
                content_hash(stored[0], stored[1], "\n".join(names.get(image_id, [])))
                if stored
                else None
            )
            out[image_id] = PageDecoration(len(names.get(image_id, [])), digest)
        return out

    def annotations_hash(self, image_id: str) -> str | None:
        """One row's ``content_hash`` without decoding its document (``image_out`` needs no more)."""
        with self.connect() as conn:
            row = conn.execute(
                "SELECT style_json, labels_json FROM annotations WHERE image_id = ?", (image_id,)
            ).fetchone()
            if row is None:
                return None
            names = _names_text(conn, image_id)
        return content_hash(row["style_json"], row["labels_json"], names)

    # -- annotations --------------------------------------------------------------

    def save_annotations(self, ann: Annotations) -> None:
        style_json, labels_json = _annotation_row(ann)
        with self.connect() as conn, _transaction(conn):
            conn.execute(
                "INSERT INTO annotations (image_id, style_json, labels_json, version, updated_at)"
                " VALUES (?, ?, ?, ?, ?)"
                " ON CONFLICT (image_id) DO UPDATE SET style_json = excluded.style_json,"
                " labels_json = excluded.labels_json, version = excluded.version,"
                " updated_at = excluded.updated_at",
                (ann.image_id, style_json, labels_json, ann.version, ann.updated_at),
            )
            _reindex_image(conn, ann.image_id)

    def update_annotations_if_version(self, ann: Annotations, expected_version: int) -> bool:
        """Store ``ann`` only if the row still holds ``expected_version`` (optimistic
        concurrency for the editor's autosave). False when another writer got there first,
        or when the image has no annotations row. The catalogue index follows in the same
        transaction."""
        style_json, labels_json = _annotation_row(ann)
        with self.connect() as conn, _transaction(conn):
            cur = conn.execute(
                "UPDATE annotations SET style_json = ?, labels_json = ?, version = ?,"
                " updated_at = ? WHERE image_id = ? AND version = ?",
                (
                    style_json,
                    labels_json,
                    ann.version,
                    ann.updated_at,
                    ann.image_id,
                    expected_version,
                ),
            )
            if cur.rowcount != 1:
                return False
            _reindex_image(conn, ann.image_id)
            return True

    # -- catalogue index (#302) -------------------------------------------------

    def reindex_collections(self) -> int:
        """Re-derive every image's ``collection_entries`` rows and return how many images
        changed. Run at every start, after the catalogue backfill: a new ``collections.json``,
        a names correction or a restored database cannot leave the index stale."""
        with self.connect() as conn, _transaction(conn, immediate=True):
            return _reindex_all(conn)

    def entry_photos(
        self, *, public: bool, collection: CollectionKey | None = None, labelled: bool = True
    ) -> list[EntryPhoto]:
        """The catalogue index joined with its images, newest image first: every solved image
        for the owner; for a visitor (``public``) only published ones with an export stamp.
        ``labelled=False`` gives the other half instead, the entries in an image with their
        label off (#307); that half is the owner's alone.
        Whether the export files still exist is the caller's check. Without the WCS header.
        An index cell that is not UTF-8 (never written by this code) is left out with a
        warning, as the index's own reader does, so one odd row cannot fail the section."""
        if public and not labelled:
            raise ValueError("unlabelled entries are never public")
        conds = [f"images.{_SOLVED_COND}", "ce.labelled = ?"]
        values: list[object] = [int(labelled)]
        if public:
            conds += ["images.published = 1", "images.exported_at IS NOT NULL"]
        if collection is not None:
            conds.append("ce.collection = ?")
            values.append(collection)
        # No column name is shared by the two tables, so the image columns need no prefix.
        sql = (
            "SELECT CAST(ce.collection AS BLOB) AS ce_collection,"
            f" CAST(ce.designation AS BLOB) AS ce_designation, {_LIGHT_COLUMNS}"
            " FROM collection_entries ce JOIN images ON images.id = ce.image_id"
            f" WHERE {' AND '.join(conds)}"
            " ORDER BY images.rowid DESC, ce.collection, ce.designation"
        )
        with self.connect() as conn:
            rows = conn.execute(sql, values).fetchall()
        out: list[EntryPhoto] = []
        images: dict[str, ImageRecord] = {}
        for row in rows:  # an image with several entries is parsed once
            image = images.get(row["id"])
            if image is None:
                image = images[row["id"]] = _row_to_image(row)
            try:
                entry = _text(row["ce_collection"]), _text(row["ce_designation"])
            except (ValueError, TypeError):
                log.warning("catalogue index: skipping an unreadable row of image %s", image.id)
                continue
            out.append(EntryPhoto(*entry, image))
        return out

    def collection_entries(self, image_id: str, *, labelled: bool = True) -> set[tuple[str, str]]:
        """The ``(collection, designation)`` pairs stored for one image: the photographed ones,
        or with ``labelled=False`` those in frame with their label off."""
        with self.connect() as conn:
            stored = _stored_entries(conn, image_id)
        return {entry for entry, on in stored.items() if on == labelled}

    def get_annotations(self, image_id: str) -> Annotations | None:
        with self.connect() as conn:
            row = conn.execute(
                "SELECT * FROM annotations WHERE image_id = ?", (image_id,)
            ).fetchone()
            if row is None:
                return None
            names = _names_text(conn, image_id)
        return Annotations(
            image_id=row["image_id"],
            style=_load_style(row["style_json"], image_id),
            labels=_load_labels(row["labels_json"], image_id),
            version=row["version"],
            updated_at=row["updated_at"],
            content_hash=content_hash(row["style_json"], row["labels_json"], names),
        )
