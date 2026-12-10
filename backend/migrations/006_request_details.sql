-- The site collects a category, room and a timeframe on every custom request.
ALTER TABLE custom_requests ADD COLUMN category_id TEXT;
ALTER TABLE custom_requests ADD COLUMN room TEXT;
ALTER TABLE custom_requests ADD COLUMN needed_within_days INTEGER;
