"""Tiny SQLite-backed todo store (stdlib only)."""
import os
import sqlite3
from datetime import datetime

HERE = os.path.dirname(os.path.abspath(__file__))
DB_PATH = os.path.join(HERE, "state", "todos.db")


class TodoStore:
    def __init__(self, path=None):
        self.path = path or DB_PATH
        os.makedirs(os.path.dirname(self.path), exist_ok=True)
        self._conn = sqlite3.connect(self.path)
        self._conn.execute(
            "CREATE TABLE IF NOT EXISTS todos ("
            " id INTEGER PRIMARY KEY AUTOINCREMENT,"
            " text TEXT NOT NULL,"
            " created_at TEXT NOT NULL,"
            " done INTEGER NOT NULL DEFAULT 0)"
        )
        self._conn.commit()

    def add(self, text):
        cur = self._conn.execute(
            "INSERT INTO todos(text, created_at) VALUES (?, ?)",
            (text, datetime.now().strftime("%Y-%m-%d %H:%M")))
        self._conn.commit()
        return cur.lastrowid

    def list(self, include_done=False):
        q = "SELECT id, text, created_at, done FROM todos"
        if not include_done:
            q += " WHERE done = 0"
        q += " ORDER BY done ASC, id DESC"
        return [{"id": r[0], "text": r[1], "created_at": r[2], "done": bool(r[3])}
                for r in self._conn.execute(q)]

    def set_done(self, todo_id, done=True):
        cur = self._conn.execute("UPDATE todos SET done = ? WHERE id = ?", (int(done), int(todo_id)))
        self._conn.commit()
        return cur.rowcount > 0

    def delete(self, todo_id):
        cur = self._conn.execute("DELETE FROM todos WHERE id = ?", (int(todo_id),))
        self._conn.commit()
        return cur.rowcount > 0
