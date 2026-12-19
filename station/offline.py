"""Tiny SQLite store for offline weigh events and cached master data."""
import json
import sqlite3
import time


class OfflineQueue:
    def __init__(self, path):
        self.conn = sqlite3.connect(path, check_same_thread=False)
        self.conn.execute(
            "create table if not exists pending_events ("
            "id text primary key, payload text not null, attempts integer not null default 0, "
            "created_at text not null)"
        )
        self.conn.execute(
            "create table if not exists pending_case_labels ("
            "id text primary key, payload text not null, attempts integer not null default 0, "
            "created_at text not null)"
        )
        self.conn.execute(
            "create table if not exists case_state ("
            "key text primary key, unit_count integer not null default 0, "
            "total_net_g real not null default 0, updated_at text not null)"
        )
        self.conn.execute(
            "create table if not exists cache (key text primary key, value text not null, "
            "updated_at text not null)"
        )
        self.conn.commit()

    # -- pending events -------------------------------------------------
    def put_event(self, event_id, payload):
        self.conn.execute(
            "insert or ignore into pending_events (id, payload, created_at) values (?, ?, ?)",
            (event_id, json.dumps(payload), time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())),
        )
        self.conn.commit()

    def events(self, limit=100):
        rows = self.conn.execute(
            "select id, payload, attempts from pending_events order by created_at limit ?", (limit,)
        ).fetchall()
        return [{"id": r[0], "payload": json.loads(r[1]), "attempts": r[2]} for r in rows]

    def ack(self, event_id):
        self.conn.execute("delete from pending_events where id = ?", (event_id,))
        self.conn.commit()

    def fail(self, event_id):
        self.conn.execute(
            "update pending_events set attempts = attempts + 1 where id = ?", (event_id,)
        )
        self.conn.commit()

    def pending_count(self):
        return self.conn.execute("select count(*) from pending_events").fetchone()[0]

    # -- pending case labels --------------------------------------------
    def put_case_label(self, label_id, payload):
        self.conn.execute(
            "insert or ignore into pending_case_labels (id, payload, created_at) "
            "values (?, ?, ?)",
            (label_id, json.dumps(payload),
             time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())),
        )
        self.conn.commit()

    def case_labels(self, limit=100):
        rows = self.conn.execute(
            "select id, payload, attempts from pending_case_labels "
            "order by created_at limit ?", (limit,)
        ).fetchall()
        return [{"id": r[0], "payload": json.loads(r[1]), "attempts": r[2]} for r in rows]

    def ack_case_label(self, label_id):
        self.conn.execute("delete from pending_case_labels where id = ?", (label_id,))
        self.conn.commit()

    def fail_case_label(self, label_id):
        self.conn.execute(
            "update pending_case_labels set attempts = attempts + 1 where id = ?",
            (label_id,),
        )
        self.conn.commit()

    def pending_case_count(self):
        return self.conn.execute("select count(*) from pending_case_labels").fetchone()[0]

    # -- case progress --------------------------------------------------
    def get_case_state(self, key):
        row = self.conn.execute(
            "select unit_count, total_net_g from case_state where key = ?", (key,)
        ).fetchone()
        if not row:
            return {"unit_count": 0, "total_net_g": 0.0}
        return {"unit_count": int(row[0]), "total_net_g": float(row[1])}

    def set_case_state(self, key, unit_count, total_net_g):
        self.conn.execute(
            "insert or replace into case_state (key, unit_count, total_net_g, updated_at) "
            "values (?, ?, ?, ?)",
            (key, int(unit_count), float(total_net_g),
             time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())),
        )
        self.conn.commit()

    def clear_case_state(self, key):
        self.conn.execute("delete from case_state where key = ?", (key,))
        self.conn.commit()

    # -- cached master data ---------------------------------------------
    def set_cache(self, key, value):
        self.conn.execute(
            "insert or replace into cache (key, value, updated_at) values (?, ?, ?)",
            (key, json.dumps(value), time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())),
        )
        self.conn.commit()

    def get_cache(self, key, default=None):
        row = self.conn.execute("select value from cache where key = ?", (key,)).fetchone()
        return json.loads(row[0]) if row else default
