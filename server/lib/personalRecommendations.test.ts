import assert from 'node:assert/strict';
import { it } from 'node:test';
import {
  publicRatingAdjustment,
  recommendationCategories,
  selectBalancedRecommendations,
  type RecommendationCategory,
} from './personalRecommendations';

const candidate = (
  category: RecommendationCategory,
  id: number,
  score = 1,
  personalized = true
) => ({
  category,
  score,
  personalized,
  result: { id },
  mediaType: category === 'movie' ? ('movie' as const) : ('tv' as const),
});

it('uses the public average while tempering ratings with few votes', () => {
  assert.ok(publicRatingAdjustment(8, 1000) > publicRatingAdjustment(10, 4));
  assert.ok(publicRatingAdjustment(4, 1000) < publicRatingAdjustment(8, 1000));
  assert.equal(publicRatingAdjustment(10, 0), 0);
});

it('interleaves all three categories even when one has far stronger scores', () => {
  const categories = recommendationCategories(true);
  const pool = categories.flatMap((category, type) =>
    Array.from({ length: 20 }, (_, id) =>
      candidate(category, id, type === 0 ? 10 : 1)
    )
  );
  const selected = selectBalancedRecommendations(pool, categories);
  assert.equal(selected.length, 20);
  assert.deepEqual(
    selected.slice(0, 6).map(({ category }) => category),
    [...categories, ...categories]
  );
  assert.deepEqual(
    categories.map(
      (category) => selected.filter((item) => item.category === category).length
    ),
    [7, 7, 6]
  );
});

it('excludes anime when disabled and keeps fallback and sparse results bounded', () => {
  const movies = Array.from({ length: 20 }, (_, id) => candidate('movie', id));
  const selected = selectBalancedRecommendations(
    [
      ...movies,
      candidate('anime', 1, 100),
      candidate('series', 2, 1),
      candidate('series', 3, 10, false),
    ],
    recommendationCategories(false)
  );
  assert.equal(selected.filter((item) => item.category === 'movie').length, 10);
  assert.deepEqual(
    selected
      .filter((item) => item.category === 'series')
      .map((item) => item.result.id),
    [2, 3]
  );
  assert.ok(selected.every(({ category }) => category !== 'anime'));
});
