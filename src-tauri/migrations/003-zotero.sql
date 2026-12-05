BEGIN IMMEDIATE;
CREATE TABLE IF NOT EXISTS zotero_libraries (
  server_id TEXT NOT NULL, library_id TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 0,
  last_sync INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(server_id,library_id)
);
CREATE TABLE IF NOT EXISTS zotero_objects (
  server_id TEXT NOT NULL, library_id TEXT NOT NULL, kind TEXT NOT NULL,
  item_key TEXT NOT NULL, version INTEGER NOT NULL, data TEXT NOT NULL,
  present INTEGER NOT NULL DEFAULT 1, PRIMARY KEY(server_id,library_id,kind,item_key)
);
CREATE TABLE IF NOT EXISTS zotero_links (
  server_id TEXT NOT NULL, library_id TEXT NOT NULL, item_key TEXT NOT NULL,
  attachment_key TEXT NOT NULL, paper_id TEXT REFERENCES papers(id) ON DELETE SET NULL,
  detached INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(server_id,library_id,attachment_key)
);
CREATE INDEX IF NOT EXISTS zotero_links_paper ON zotero_links(paper_id);
CREATE TABLE IF NOT EXISTS external_files (
  paper_id TEXT PRIMARY KEY REFERENCES papers(id) ON DELETE CASCADE,
  path TEXT NOT NULL
);
PRAGMA user_version=3;
COMMIT;
