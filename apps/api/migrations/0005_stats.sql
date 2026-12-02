ALTER TABLE stats_snapshots ADD COLUMN source TEXT NOT NULL DEFAULT 'legacy';
ALTER TABLE stats_snapshots ADD COLUMN provider_identity TEXT NOT NULL DEFAULT '';
ALTER TABLE stats_snapshots ADD COLUMN following INTEGER;
ALTER TABLE stats_snapshots ADD COLUMN video_title TEXT;
ALTER TABLE stats_snapshots ADD COLUMN videos_truncated INTEGER NOT NULL DEFAULT 0;
CREATE UNIQUE INDEX idx_stats_daily ON stats_snapshots(account_id,source,provider_identity,taken_at,COALESCE(tiktok_video_id,''))
  WHERE source <> 'legacy';
CREATE INDEX idx_stats_history ON stats_snapshots(account_id,source,provider_identity,taken_at);
CREATE INDEX idx_mock_stats_posts ON posts(account_id,published_at) WHERE status='published' AND publish_id LIKE 'mock:%';
