BEGIN IMMEDIATE;
CREATE TABLE IF NOT EXISTS qa_threads (
  id TEXT PRIMARY KEY, paper_id TEXT NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
  document_sha TEXT NOT NULL, title TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 0,
  created INTEGER NOT NULL, updated INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS qa_threads_paper ON qa_threads(paper_id,updated);
CREATE TABLE IF NOT EXISTS qa_previews (
  id TEXT PRIMARY KEY, paper_id TEXT NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
  thread_id TEXT NOT NULL REFERENCES qa_threads(id) ON DELETE CASCADE,
  created INTEGER NOT NULL, data TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS qa_turns (
  id TEXT PRIMARY KEY, paper_id TEXT NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
  thread_id TEXT NOT NULL REFERENCES qa_threads(id) ON DELETE CASCADE,
  created INTEGER NOT NULL, status TEXT NOT NULL, cache_key TEXT NOT NULL, data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS qa_turns_thread ON qa_turns(thread_id,created);
CREATE INDEX IF NOT EXISTS qa_turns_cache ON qa_turns(cache_key,status);
PRAGMA user_version=5;
COMMIT;
