CREATE TABLE IF NOT EXISTS stage_copies (
  video TEXT PRIMARY KEY REFERENCES stage_videos(id),
  tenant TEXT NOT NULL REFERENCES tenants(id),
  drive_account TEXT NOT NULL REFERENCES storage_accounts(id),
  drive_file TEXT NOT NULL,
  r2_key TEXT NOT NULL UNIQUE,
  size INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('copying','r2','drive')),
  lease INTEGER NOT NULL,
  updated INTEGER NOT NULL
);
