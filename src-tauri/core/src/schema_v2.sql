-- Changes made on a phone, kept until the computer has recorded them.
CREATE TABLE sync_ops(seq INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, body TEXT NOT NULL);
-- On the computer: how far each phone has been recorded, and which record here stands for which record there.
CREATE TABLE sync_peers(device TEXT PRIMARY KEY, base TEXT NOT NULL, seq INTEGER NOT NULL, problems TEXT NOT NULL DEFAULT '[]') WITHOUT ROWID;
CREATE TABLE sync_map(device TEXT NOT NULL, tbl TEXT NOT NULL, theirs INTEGER NOT NULL, ours INTEGER NOT NULL, PRIMARY KEY(device,tbl,theirs)) WITHOUT ROWID;
