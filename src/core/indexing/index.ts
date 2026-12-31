/**
 * Derived SQLite index (spec §10.1): FTS5 search, metadata, ID → path map.
 * Always rebuildable from the repository with `haversack reindex` (the command arrives in Step 7).
 */
export { SearchIndex } from './search-index.js';
export type {
  IndexStats,
  ReindexOptions,
  ReindexResult,
  SearchHit,
  SearchOptions,
  SkillHit,
  SkillSearchOptions,
} from './search-index.js';
export { buildMatchQuery, queryWords } from './match-query.js';
