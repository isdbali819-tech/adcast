ALTER TABLE tenants ADD COLUMN show_name_on_tv INTEGER NOT NULL DEFAULT 1
  CHECK (show_name_on_tv IN (0, 1));
