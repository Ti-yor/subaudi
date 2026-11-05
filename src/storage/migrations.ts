export const migrations = [
  `CREATE TABLE IF NOT EXISTS records(kind TEXT NOT NULL,id TEXT NOT NULL,value TEXT NOT NULL,PRIMARY KEY(kind,id));`,
  `CREATE VIRTUAL TABLE IF NOT EXISTS block_search USING fts5(doc UNINDEXED,block UNINDEXED,body,tokens,tokenize='unicode61');`,
  // Annotations and explanations, searched literally (instr) like the reader's text search, so CJK
  // needs no tokenizer. Kept in sync by Store.put/remove; rebuilt at start-up when it drifts.
  `CREATE TABLE IF NOT EXISTS note_search(kind TEXT NOT NULL,id TEXT NOT NULL,doc TEXT NOT NULL,color TEXT,body TEXT NOT NULL,created TEXT,PRIMARY KEY(kind,id));
   CREATE INDEX IF NOT EXISTS note_search_doc ON note_search(doc);`,
];
