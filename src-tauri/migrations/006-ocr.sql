BEGIN IMMEDIATE;
CREATE TABLE IF NOT EXISTS ocr_pages (
  paper_id TEXT NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
  page INTEGER NOT NULL,
  document_sha TEXT NOT NULL,
  data TEXT NOT NULL,
  PRIMARY KEY(paper_id,page)
);
PRAGMA user_version=6;
COMMIT;
