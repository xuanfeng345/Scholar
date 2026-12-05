BEGIN IMMEDIATE;
CREATE TABLE IF NOT EXISTS block_index (
  paper_id TEXT PRIMARY KEY REFERENCES papers(id) ON DELETE CASCADE,
  document_sha TEXT NOT NULL, complete INTEGER NOT NULL DEFAULT 0,
  parser_version TEXT NOT NULL DEFAULT '', updated INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS document_blocks (
  paper_id TEXT NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
  page_index INTEGER NOT NULL, block_id TEXT NOT NULL,
  document_sha TEXT NOT NULL, text TEXT NOT NULL, quads TEXT NOT NULL,
  confidence TEXT NOT NULL, parser_version TEXT NOT NULL,
  PRIMARY KEY(paper_id,block_id)
);
CREATE INDEX IF NOT EXISTS document_blocks_page ON document_blocks(paper_id,page_index);
PRAGMA user_version=4;
COMMIT;
