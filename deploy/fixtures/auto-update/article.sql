-- One synthetic story for the rehearsal site, so that the list, a story page and the API have something to show.
INSERT INTO sources (id, name, kind, config, enabled) VALUES ('rehearsal', '演练来源', 'rss', '{}', false);
-- Finished in every respect (processed, dated, grouped, judged): the worker works on what is not, and takes this story down again.
INSERT INTO articles (id, source_id, identity_key, url, title, published_at, discovered_at, timeline_at, language, body_text, body_status, raw,
    processing_state, source_date_state, grouping_status, grouping_input_revision)
  VALUES ('rehearsal0article0000001', 'rehearsal', 'rehearsal0article0000001', 'https://example.invalid/rehearsal', '演练：某铜矿公布季度产量', now(), now(), now(), 'zh',
    '演练数据，不是真实新闻。', 'ok', '{}', 'analyzed', 'reliable', 'complete', 1);
INSERT INTO analyses (article_id, input_revision, origin, model, prompt_version, relevance, selected, output)
  SELECT id, revision, 'model', 'rehearsal', 'rehearsal', 'pass', true, '{"scores":null,"writer":"rehearsal"}' FROM articles WHERE id = 'rehearsal0article0000001';
INSERT INTO publications (article_id, title, summary, source_id, channel, url, published_at, discovered_at, timeline_at, sort_at, visibility, eligible, selected,
    selection_candidate, score, visible_after, search_text)
  VALUES ('rehearsal0article0000001', '演练：某铜矿公布季度产量', '演练数据，不是真实新闻。', 'rehearsal', 'news', 'https://example.invalid/rehearsal', now(), now(), now(), now(),
    'public', true, true, true, 80, now() - interval '1 hour', '演练：某铜矿公布季度产量');
INSERT INTO pool_search (article_id, direct, body) VALUES ('rehearsal0article0000001', '演练：某铜矿公布季度产量', '') ON CONFLICT (article_id) DO NOTHING;
